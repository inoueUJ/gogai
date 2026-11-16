/**
 * Loads the built extension into a real (headless) Chrome and verifies the half
 * of the system the Bun harness can't reach:
 *
 *   1. the MV3 service worker registers,
 *   2. the new-tab override renders (the API-key screen on a fresh profile),
 *   3. the worker answers `subscribe` on the build port with a snapshot,
 *   4. `startBuild` with no API key fails cleanly with an error message,
 *   5. `chrome.history` is readable, so the `history` permission is real.
 *   6. 保存してあるページが、表示用の sandbox で絵になる。
 *   7. その sandbox は、chrome.* を持たず、出どころが "null" で、通信できない。
 *   8. 帯の検索窓が出ていて、chrome.search を呼べる（search の権限が本物）。ページの枠は帯の下に収まる。
 *
 * No API calls are made. Chrome 136+ ignores `--load-extension`, so the
 * extension is loaded over CDP's Extensions domain instead.
 *
 * Run: pnpm build && pnpm extension:test
 * Set CHROME_PATH if Chrome isn't at the default macOS location.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const EXT = join(import.meta.dir, "../apps/extension/.output/chrome-mv3");
const PORT = 9333;

if (!existsSync(join(EXT, "manifest.json"))) {
  console.error(`No build at ${EXT}. Run: pnpm build`);
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), "hp-ext-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label: string, pass: boolean, extra?: string) => {
  console.log(`${pass ? "✅" : "❌"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!pass) failures++;
};

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--enable-unsafe-extension-debugging", // required for the CDP Extensions domain
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function getJson(path: string) {
  return (await fetch(`http://127.0.0.1:${PORT}${path}`)).json() as Promise<any>;
}

/** Minimal CDP client over a target's websocket. */
async function cdp(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const waiters = new Map<number, (v: any) => void>();
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && waiters.has(msg.id)) {
      waiters.get(msg.id)!(msg);
      waiters.delete(msg.id);
    }
  };
  const send = (method: string, params: unknown = {}) =>
    new Promise<any>((res) => {
      const n = ++id;
      waiters.set(n, res);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  return {
    send,
    close: () => ws.close(),
    async evaluate<T>(expression: string): Promise<T> {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      const ex = r.result?.exceptionDetails;
      if (ex) throw new Error(ex.exception?.description ?? JSON.stringify(ex));
      return r.result?.result?.value as T;
    },
  };
}

try {
  let version: any;
  for (let i = 0; i < 80; i++) {
    try {
      version = await getJson("/json/version");
      break;
    } catch {
      await sleep(250);
    }
  }
  if (!version) throw new Error("Chrome devtools endpoint never came up");
  console.log(`   ${version.Browser}\n`);

  // ---- load the unpacked extension ----------------------------------------
  const browser = await cdp(version.webSocketDebuggerUrl);
  const loaded = await browser.send("Extensions.loadUnpacked", { path: EXT });
  const extId: string | undefined = loaded.result?.id;
  if (!extId) throw new Error(`loadUnpacked failed: ${JSON.stringify(loaded)}`);
  console.log(`   extension id: ${extId}\n`);

  // ---- 1. service worker ---------------------------------------------------
  let sw: any;
  for (let i = 0; i < 40 && !sw; i++) {
    const targets: any[] = await getJson("/json/list");
    sw = targets.find((t) => t.type === "service_worker" && t.url.includes(extId));
    if (!sw) await sleep(250);
  }
  check("MV3 service worker registered", Boolean(sw), sw?.url.split("/").pop());

  // ---- 2. new-tab override renders ----------------------------------------
  const targets: any[] = await getJson("/json/list");
  const blank = targets.find((t) => t.type === "page");
  if (!blank) throw new Error("no page target to navigate");

  const page = await cdp(blank.webSocketDebuggerUrl);
  await page.send("Runtime.enable");
  await page.send("Page.enable");
  const nav = await page.send("Page.navigate", { url: `chrome-extension://${extId}/newtab.html` });
  if (nav.result?.errorText) throw new Error(`navigate failed: ${nav.result.errorText}`);

  let href = "";
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      href = await page.evaluate<string>("location.href");
      const ready = await page.evaluate<string>("document.readyState");
      if (href.startsWith("chrome-extension://") && ready === "complete") break;
    } catch {
      /* navigation in flight */
    }
  }
  check("new-tab override loads", href.startsWith("chrome-extension://"), href);

  await sleep(2500); // let React mount
  const bodyText = await page.evaluate<string>("document.body.innerText");
  check(
    "renders the API-key setup screen",
    /API キーを入れる/.test(bodyText),
    bodyText.split("\n").filter(Boolean)[0]?.slice(0, 50),
  );

  // Open a build port, send one message, and collect replies for a moment.
  const talk = (msg: object, waitMs: number) =>
    page.evaluate<string>(`
      new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: "homepage-agent" });
        const replies = [];
        port.onMessage.addListener((m) => replies.push(m));
        port.postMessage(${JSON.stringify(msg)});
        setTimeout(() => { port.disconnect(); resolve(JSON.stringify(replies)); }, ${waitMs});
      })
    `).then((raw) => JSON.parse(raw) as any[]);

  // ---- 3. subscribe → snapshot ---------------------------------------------
  const subscribed = await talk({ kind: "subscribe" }, 1500);
  const snapshot = subscribed.find((m) => m.kind === "snapshot");
  check(
    "worker answers subscribe with a build snapshot",
    Boolean(snapshot) && snapshot.state.running === false,
    JSON.stringify(subscribed[0])?.slice(0, 80),
  );

  // ---- 4. startBuild without a key fails cleanly ----------------------------
  const started = await talk({ kind: "startBuild" }, 3000);
  const error = started.find((m) => m.kind === "error");
  check("startBuild with no API key reports an error", /API キー/.test(error?.message ?? ""), error?.message);

  // ---- 4b. にせのキーへの入れ替えは断られ、保存は変わらない ------------------
  // Anthropic に、にせのキーで1回だけ聞く（料金はかからない）。通信が無いと、この確かめは失敗する。
  const replaced = await page.evaluate<string>(`
    (async () => {
      const result = await chrome.runtime.sendMessage({ kind: "replaceApiKey", key: "sk-ant-not-a-real-key" });
      const { apiKey } = await chrome.storage.local.get("apiKey");
      return JSON.stringify({ result, saved: apiKey ?? null });
    })()
  `).then((raw) => JSON.parse(raw) as { result?: { ok: boolean; error?: string }; saved: string | null });
  check(
    "replaceApiKey rejects a key Anthropic refuses and saves nothing",
    replaced.result?.ok === false && replaced.saved === null,
    replaced.result?.error?.slice(0, 60),
  );

  // ---- 5. chrome.history is readable ---------------------------------------
  const domains = await page.evaluate<string[]>(`
    (async () => {
      const seed = [
        "https://news.ycombinator.com/",
        "https://news.ycombinator.com/item?id=1",
        "https://lobste.rs/",
        "https://arstechnica.com/",
      ];
      for (const url of seed) await chrome.history.addUrl({ url });
      await new Promise((r) => setTimeout(r, 500));
      const items = await chrome.history.search({ text: "", startTime: 0, maxResults: 100 });
      return [...new Set(items.map((i) => new URL(i.url).hostname))];
    })()
  `);
  check(
    "chrome.history is readable (seeded domains returned)",
    domains.includes("news.ycombinator.com"),
    domains.join(", "),
  );

  // ---- 6. 保存してあるページが、sandbox で絵になる ---------------------------
  // にせのキーで、キーの入力画面を通り抜ける。自動作成は切るので、作る仕事は始まらない。
  const homepage = `import React, { useState } from "react";
export default function PersonalizedHomepage() {
  const [edition] = useState("確かめ用の号外");
  return <h1>{edition}</h1>;
}`;
  await page.evaluate(`chrome.storage.local.set({
    apiKey: "sk-ant-placeholder",
    autoRebuild: false,
    homepageData: { code: ${JSON.stringify(homepage)}, timestamp: new Date().toISOString() },
  })`);
  await page.send("Page.reload");

  const previewUrl = `chrome-extension://${extId}/preview.html`;
  let previewTarget: any;
  for (let i = 0; i < 40 && !previewTarget; i++) {
    await sleep(250);
    previewTarget = (await getJson("/json/list")).find((t: any) => t.type === "iframe" && t.url === previewUrl);
  }
  let seen: { text: string; origin: string; hasChrome: boolean; fetch: string } | undefined;
  if (previewTarget) {
    const frame = await cdp(previewTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 20; i++) {
      seen = JSON.parse(
        await frame.evaluate<string>(`
          (async () => JSON.stringify({
            text: document.body.innerText,
            origin: self.origin,
            hasChrome: typeof chrome !== "undefined" && Boolean(chrome.storage || chrome.runtime?.sendMessage),
            fetch: await fetch("https://example.com/").then(() => "reached", () => "blocked"),
          }))()
        `),
      );
      if (seen!.text.includes("確かめ用の号外")) break;
      await sleep(250);
    }
    frame.close();
  }
  check(
    "saved homepage renders in the preview sandbox",
    Boolean(seen?.text.includes("確かめ用の号外")),
    seen?.text.slice(0, 50) ?? "preview の枠が見つからない",
  );

  // ---- 7. sandbox は、何も持っていない ---------------------------------------
  check(
    "preview sandbox has an opaque origin and no chrome.* APIs",
    seen?.origin === "null" && seen.hasChrome === false,
    seen && `origin=${seen.origin} chrome=${seen.hasChrome}`,
  );
  check("preview sandbox cannot fetch", seen?.fetch === "blocked", seen && `fetch=${seen.fetch}`);

  // ---- 8. 帯（検索窓）と、その下のページ ----------------------------------------
  const shell = JSON.parse(
    await page.evaluate<string>(`
      (() => {
        const header = document.querySelector("header");
        const frame = document.querySelector("iframe");
        return JSON.stringify({
          hasSearchBox: Boolean(header?.querySelector('input[type="search"]')),
          canSearch: typeof chrome.search?.query === "function",
          headerBottom: header?.getBoundingClientRect().bottom ?? -1,
          frameTop: frame?.getBoundingClientRect().top ?? -1,
          frameBottom: frame?.getBoundingClientRect().bottom ?? -1,
          windowHeight: innerHeight,
        });
      })()
    `),
  ) as {
    hasSearchBox: boolean;
    canSearch: boolean;
    headerBottom: number;
    frameTop: number;
    frameBottom: number;
    windowHeight: number;
  };
  check("header shows a search box", shell.hasSearchBox);
  check("chrome.search is callable (search permission is real)", shell.canSearch);
  check(
    "homepage frame sits below the header and fits the window",
    shell.headerBottom > 0 && shell.frameTop >= shell.headerBottom && shell.frameBottom <= shell.windowHeight,
    `header=${shell.headerBottom} frame=${shell.frameTop}..${shell.frameBottom} window=${shell.windowHeight}`,
  );

  page.close();
  browser.close();
} catch (err) {
  console.error(`\n❌ ${err instanceof Error ? err.message : err}`);
  failures++;
} finally {
  chrome.kill("SIGKILL");
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

console.log(
  `\n${failures === 0 ? "\x1b[32mEXTENSION VERIFIED\x1b[0m" : `\x1b[31m${failures} check(s) failed\x1b[0m`}`,
);
process.exit(failures === 0 ? 0 : 1);

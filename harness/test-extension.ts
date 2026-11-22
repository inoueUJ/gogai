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
 *   8. 帯の検索窓が出ていて、chrome.search を呼べる（search の権限が本物）。
 *      広い窓では、検索窓が帯の真ん中にある。リンクは、名前の付いたアイコン（favicon の権限が本物）。
 *      「作り直す」は帯ではなく、段の見出しの横にある。短いページの枠は、見出しの下の残りをちょうど埋める。
 *   9. 長いページでは枠が中身の高さまで伸びる。スクロールするのはタブ全体で、枠の中ではない。
 *  10. 決まりどおりに書いたページに、sandbox の見た目（page.css と tokens.css）が効いている。
 *  11. 設定の「必ず読むページ」が、書いている途中から、読む行と読まない行を出す。
 *  12. ページに差し込むスクリプトが、送りながら投稿を集める。見えている分しか持たないタイムラインでも、
 *      通り過ぎた投稿が返る。ふつうのページでは、同じ記事を2回返さない。
 *  12b. 取るためのスクリプトが入ったページは、キーもクリックも受け付けない（窓を前に出して読むときの守り）。
 *  14. 裏側が自分で取りに行く通信（RSS）も、どのアドレスから届いたかが見える。家の中のアドレスを断る守りが、それに頼っている。
 *  13. 帯の検索窓に打って Enter を押すと、そのタブが検索結果へ向かう（外へは出さず、行き先だけ見る）。
 *
 * ここで確かめられないもの：キー入力がどの窓に向いているか、窓がほかの窓に隠れているか。
 * 画面なしの Chrome には、どちらも無い。それは pnpm extension:focus（画面あり）で確かめる。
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
import { FEED_PAGE, FEED_POSTS, KEYS_PAGE, PLAIN_ARTICLES, PLAIN_PAGE } from "./fixtures/feed-page";
import { RSS_20 } from "./fixtures/feeds";
import { SAMPLE_HOMEPAGE } from "./fixtures/sample-homepage";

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

/** 確かめ用のページを、この PC の中だけで出す（12 で使う）。外へは何も出さない。 */
const fixtures = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) =>
    new URL(req.url).pathname === "/feed.xml"
      ? new Response(RSS_20, { headers: { "content-type": "application/rss+xml; charset=utf-8" } })
      : new Response({ "/plain": PLAIN_PAGE, "/keys": KEYS_PAGE }[new URL(req.url).pathname] ?? FEED_PAGE, {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
});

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
  /** 返事ではない知らせ（どこへ移ろうとしたか、など）。頼んだ分だけ届く。 */
  const events: any[] = [];
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && waiters.has(msg.id)) {
      waiters.get(msg.id)!(msg);
      waiters.delete(msg.id);
    } else if (msg.method) {
      events.push(msg);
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
    events,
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

  // ---- 8. 帯（検索窓）と、その下の段 --------------------------------------------
  const shell = JSON.parse(
    await page.evaluate<string>(`
      (() => {
        const header = document.querySelector("header");
        const head = document.querySelector(".sec-head");
        const frame = document.querySelector("iframe");
        const hasRebuild = (el) => [...(el?.querySelectorAll("button") ?? [])].some((b) => b.textContent.includes("作り直す"));
        return JSON.stringify({
          hasSearchBox: Boolean(header?.querySelector('input[type="search"]')),
          canSearch: typeof chrome.search?.query === "function",
          rebuildInHeader: hasRebuild(header),
          rebuildInHead: hasRebuild(head),
          headBottom: head?.getBoundingClientRect().bottom ?? -1,
          frameTop: frame?.getBoundingClientRect().top ?? -1,
          frameBottom: frame?.getBoundingClientRect().bottom ?? -1,
          windowHeight: innerHeight,
        });
      })()
    `),
  ) as {
    hasSearchBox: boolean;
    canSearch: boolean;
    rebuildInHeader: boolean;
    rebuildInHead: boolean;
    headBottom: number;
    frameTop: number;
    frameBottom: number;
    windowHeight: number;
  };
  check("header shows a search box", shell.hasSearchBox);
  check("chrome.search is callable (search permission is real)", shell.canSearch);
  check("rebuild button sits beside the section heading, not in the header", shell.rebuildInHead && !shell.rebuildInHeader);

  // 帯の形：広い窓では、検索窓が帯の真ん中に来る。リンクは、名前の付いたアイコン。
  // 画面なしの Chrome の窓は狭いので、ここだけ広い窓にして測り、すぐ戻す。
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const bar = JSON.parse(
    await page.evaluate<string>(`
      (async () => {
        const header = document.querySelector("header").getBoundingClientRect();
        const box = document.querySelector('header input[type="search"]');
        const rect = box.getBoundingClientRect();
        const links = [...document.querySelectorAll("header nav a")];
        const images = links.map((a) => a.querySelector("img"));
        await Promise.all(images.map((img) => (img && !img.complete ? new Promise((r) => { img.onload = img.onerror = r; }) : null)));
        return JSON.stringify({
          offCentre: Math.round(Math.abs((rect.left + rect.right) / 2 - (header.left + header.right) / 2)),
          radius: getComputedStyle(box).borderTopLeftRadius,
          links: links.length,
          named: links.filter((a) => a.getAttribute("aria-label") && a.title).length,
          drawn: images.filter((img) => img && img.naturalWidth > 0).length,
          text: links.map((a) => a.textContent.trim()).join(""),
        });
      })()
    `),
  ) as { offCentre: number; radius: string; links: number; named: number; drawn: number; text: string };
  await page.send("Emulation.clearDeviceMetricsOverride");
  await sleep(300);
  check(
    "header: on a wide window the search box sits in the middle of the bar, with rounded ends",
    bar.offCentre <= 2 && parseFloat(bar.radius) >= 20,
    `真ん中からのずれ=${bar.offCentre}px 角の丸み=${bar.radius}`,
  );
  check(
    "header: the links are site icons with names (the favicon permission is real)",
    bar.links === 6 && bar.named === 6 && bar.drawn === 6 && bar.text === "",
    `リンク=${bar.links} 名前あり=${bar.named} 絵が出た=${bar.drawn}`,
  );
  check(
    "a short page: the frame sits below the heading and fills the rest of the window exactly",
    shell.headBottom > 0 && shell.frameTop >= shell.headBottom && Math.abs(shell.frameBottom - shell.windowHeight) <= 1,
    `heading=${shell.headBottom} frame=${shell.frameTop}..${shell.frameBottom} window=${shell.windowHeight}`,
  );

  // ---- 9. 長いページ：枠が伸びて、タブ全体がスクロールする ----------------------
  const tall = `import React from "react";
export default function PersonalizedHomepage() {
  return <div style={{ height: 3000 }}>長いページ</div>;
}`;
  await page.evaluate(`chrome.storage.local.set({
    homepageData: { code: ${JSON.stringify(tall)}, timestamp: new Date().toISOString() },
  })`);
  await page.send("Page.reload");
  let stretched = { frameHeight: 0, scrollable: false };
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    stretched = JSON.parse(
      await page.evaluate<string>(`
        (() => {
          const frame = document.querySelector("iframe");
          const main = document.querySelector(".shell-main");
          return JSON.stringify({
            frameHeight: frame?.getBoundingClientRect().height ?? 0,
            scrollable: Boolean(main) && main.scrollHeight > main.clientHeight,
          });
        })()
      `),
    );
    if (stretched.frameHeight >= 3000) break;
  }
  check(
    "a tall page: the frame grows to the content, and the tab (not the frame) scrolls",
    stretched.frameHeight >= 3000 && stretched.frameHeight < 3100 && stretched.scrollable,
    `frame=${stretched.frameHeight} scrollable=${stretched.scrollable}`,
  );

  // ---- 10. 決まりどおりのページに、sandbox の見た目が効く ------------------------
  await page.evaluate(`chrome.storage.local.set({
    homepageData: { code: ${JSON.stringify(SAMPLE_HOMEPAGE)}, timestamp: new Date().toISOString() },
  })`);
  await page.send("Page.reload");
  let styled: { listStyle: string; font: string; headingSize: string } | undefined;
  for (let i = 0; i < 40 && !styled; i++) {
    await sleep(250);
    const target = (await getJson("/json/list")).find((t: any) => t.type === "iframe" && t.url === previewUrl);
    if (!target) continue;
    const frame = await cdp(target.webSocketDebuggerUrl);
    const found = JSON.parse(
      await frame.evaluate<string>(`
        (() => {
          const list = document.querySelector(".g-block ul");
          const heading = document.querySelector(".g-block h3");
          if (!list || !heading) return "null";
          return JSON.stringify({
            listStyle: getComputedStyle(list).listStyleType,
            font: getComputedStyle(document.body).fontFamily,
            headingSize: getComputedStyle(heading).fontSize,
          });
        })()
      `),
    );
    frame.close();
    if (found) styled = found;
  }
  check(
    "a page written to the contract gets the sandbox stylesheet (no bullets, shared font, 14px block headings)",
    styled?.listStyle === "none" && Boolean(styled.font.includes("Hiragino")) && styled.headingSize === "14px",
    styled ? `list=${styled.listStyle} heading=${styled.headingSize}` : "g-block が見つからない",
  );

  // ---- 11. 設定：必ず読むページ ---------------------------------------------------
  // 3行書く。読める行、URL ではない行、「読まないサイト」に初めから入っているサイトの行。
  const pinnedStatus = await page.evaluate<string>(`
    (async () => {
      [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "設定")?.click();
      await new Promise((r) => setTimeout(r, 300));
      const box = document.querySelector('textarea[aria-describedby~="pinned-urls-status"]');
      if (!box) return "欄が見つからない";
      // React が持っている値を変えるには、要素の元の setter を通してから、input を知らせる。
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(
        box,
        "x.com/i/lists/1\\nnot a url\\nhttps://mail.google.com/mail/",
      );
      box.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const status = document.getElementById("pinned-urls-status")?.textContent ?? "";
      const help = document.getElementById("pinned-urls-help")?.textContent ?? "";
      // 「窓を前に出す」のチェックは、もう無い（C9）。窓を前に出すかは、貼られたものを見て拡張機能が決める。
      const frontSwitch = [...document.querySelectorAll('input[type="checkbox"]')].some((box) =>
        (box.closest("label")?.textContent ?? "").includes("窓を前に出す"),
      );
      [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "やめる")?.click();
      return JSON.stringify({ status, help, frontSwitch });
    })()
  `).then((raw) => (raw.startsWith("{") ? JSON.parse(raw) : { status: raw, help: "", frontSwitch: true }) as { status: string; help: string; frontSwitch: boolean });
  check(
    "settings: pinned pages show which lines will be read and which will not, before saving",
    pinnedStatus.status.includes("1件を読む") &&
      pinnedStatus.status.includes("not a url（URL の形ではない）") &&
      pinnedStatus.status.includes("https://mail.google.com/mail/（「読まないサイト」に入っている）"),
    pinnedStatus.status.slice(0, 90),
  );
  check(
    "settings: pinned pages take RSS too, and there is no switch for bringing the window in front",
    pinnedStatus.help.includes("RSS") && !pinnedStatus.frontSwitch,
    `チェックが残っている=${pinnedStatus.frontSwitch}`,
  );

  // ---- 12. 送りながら投稿を集める -------------------------------------------------
  // lib/scraper.ts が窓を前に出して読むときと同じ順番：裏で開く、読み込みを待つ、表にする、差し込む。
  // （scraper.ts そのものは裏の中にあって、ここからは呼べない。確かめるのは、差し込むスクリプトの方。）
  // 画面なしの Chrome には「ほかの窓に隠れる」が無いので、表にしたタブは必ず見えている扱いになる。
  // 本物の画面でどうなるかは、pnpm extension:focus（harness/check-focus.ts）で確かめる。
  const scrape = (path: string) =>
    page
      .evaluate<string>(`
        (async () => {
          const win = await chrome.windows.create({ focused: false, state: "normal", width: 1200, height: 800 });
          try {
            const tab = await chrome.tabs.create({ url: ${JSON.stringify(`http://127.0.0.1:${fixtures.port}${path}`)}, active: false, windowId: win.id });
            for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id)).status !== "complete"; i++) {
              await new Promise((r) => setTimeout(r, 250));
            }
            await chrome.tabs.update(tab.id, { active: true });
            const [scraped] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["/content-scripts/scraper.js"] });
            const [counted] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.querySelectorAll("article").length });
            return JSON.stringify({ html: scraped.result.html, inPage: counted.result });
          } finally {
            await chrome.windows.remove(win.id);
          }
        })()
      `)
      .then((raw) => JSON.parse(raw) as { html: string; inPage: number });

  const feed = await scrape("/feed");
  const postIds = [...feed.html.matchAll(/\/status\/(\d+)/g)].map((m) => m[1]);
  const distinct = new Set(postIds).size;
  check(
    "a feed that keeps only nearby posts: the scraper returns the posts it scrolled past, each once",
    distinct >= 15 && distinct > feed.inPage && postIds.length === distinct,
    `全部で ${FEED_POSTS} 件、ページの中に ${feed.inPage} 件、返ったのは ${distinct} 件（重複 ${postIds.length - distinct}）`,
  );

  const plain = await scrape("/plain");
  const plainArticles = plain.html.match(/<article/g)?.length ?? 0;
  check(
    "an ordinary page: nothing is returned twice, even an article whose text changes in place",
    plainArticles === PLAIN_ARTICLES && plain.inPage === PLAIN_ARTICLES,
    `ページの中に ${plain.inPage} 件、返ったのは ${plainArticles} 件`,
  );

  // ---- 12b. 取っている間、そのページは打てない、押せない ---------------------------
  // 窓を前に出して読むとき（必ず読むページの、RSS でないもの）、キー入力は取るための窓に向く。
  // 打っている字が、ログイン済みのサイトに届かないようにする守り。
  // 先に、守りが無いときは届くことを見る（届かないのが、確かめ方のせいでないと言うため）。
  const keysUrl = `http://127.0.0.1:${fixtures.port}/keys`;
  const shieldTab = await page.evaluate<number>(`
    (async () => {
      const win = await chrome.windows.create({ url: "about:blank", focused: false, state: "normal", width: 1200, height: 800 });
      const tab = await chrome.tabs.create({ url: ${JSON.stringify(keysUrl)}, active: true, windowId: win.id });
      for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id)).status !== "complete"; i++) {
        await new Promise((r) => setTimeout(r, 250));
      }
      globalThis.shieldWindow = win.id;
      return tab.id;
    })()
  `);
  const keysTarget = (await getJson("/json/list")).find((t: any) => t.type === "page" && t.url === keysUrl);
  const keysTab = await cdp(keysTarget.webSocketDebuggerUrl);
  const typeAndClick = async () => {
    await keysTab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "l", code: "KeyL", windowsVirtualKeyCode: 76, nativeVirtualKeyCode: 76, text: "l" });
    await keysTab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "l", code: "KeyL", windowsVirtualKeyCode: 76, nativeVirtualKeyCode: 76 });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await keysTab.send("Input.dispatchMouseEvent", { type, x: 100, y: 50, button: "left", clickCount: 1 });
    }
    await sleep(300);
    // ページ自身の世界（MAIN）で読む。拡張機能のスクリプトの世界からは、ページの変数が見えない。
    const got = await keysTab.evaluate<string>(`JSON.stringify(window.__got)`);
    await keysTab.evaluate(`window.__got.length = 0`);
    return JSON.parse(got) as string[];
  };
  const before = await typeAndClick();
  // 取るためのスクリプトを入れる。終わるのは待たない（送っている間に試したい）。
  await page.evaluate(`
    (() => { globalThis.shieldJob = chrome.scripting.executeScript({ target: { tabId: ${shieldTab} }, files: ["/content-scripts/scraper.js"] }); return 1; })()
  `);
  await sleep(700);
  const during = await typeAndClick();
  await page.evaluate(`globalThis.shieldJob.then(() => 1, () => 0)`);
  const after = await typeAndClick();
  keysTab.close();
  await page.evaluate(`chrome.windows.remove(globalThis.shieldWindow).then(() => 1)`);
  check(
    "a page being scraped takes no keys and no clicks (and did take them before the scraper arrived)",
    before.includes("key:l") && before.includes("click") && during.length === 0 && after.length === 0,
    `入れる前=${JSON.stringify(before)} 送っている間=${JSON.stringify(during)} 終わったあと=${JSON.stringify(after)}`,
  );

  // ---- 13. 検索窓：打って Enter を押すと、このタブが検索結果へ向かう ----------------
  // 最後にやる。このタブが、拡張機能の画面から離れるから。
  // 外へは何も出さない。通信はここで全部止めて、「どこへ行こうとしたか」だけを見る。
  await page.send("Network.enable");
  await page.send("Network.setBlockedURLs", { urls: ["*"] });
  const query = "gogai-kensaku-no-tashikame";
  const boxFocused = await page.evaluate<boolean>(`
    (() => {
      const box = document.querySelector('header input[type="search"]');
      box?.focus();
      return Boolean(box) && document.activeElement === box;
    })()
  `);
  await page.send("Input.insertText", { text: query }); // 人が打つのと同じ道（キー入力）で入れる
  const typed = await page.evaluate<string>(`document.querySelector('header input[type="search"]')?.value ?? ""`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r" });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  let wentTo = "";
  for (let i = 0; i < 24 && !wentTo; i++) {
    await sleep(250);
    // 検索エンジンは決め打ちしない。打った言葉を載せて、どこかへ移ろうとしたことだけを見る。
    const moved = page.events.find((e) => /^(Network\.requestWillBeSent|Page\.frame)/.test(e.method) && JSON.stringify(e.params ?? {}).includes(query));
    wentTo = moved ? (JSON.stringify(moved.params).match(/https?:\/\/[^"\\]+/)?.[0] ?? moved.method) : "";
  }
  check(
    "search box: typing and pressing Enter sends this tab to the default search engine",
    boxFocused && typed === query && wentTo !== "",
    wentTo ? wentTo.slice(0, 70) : `入力が向いた=${boxFocused} 打てた字=${typed}`,
  );

  // ---- 14. RSS を取りに行った先の、アドレスが見える ----------------------------------
  // 必ず読むページの RSS は、拡張機能の裏側が自分で取りに行く（lib/scraper.ts の readFeeds）。そのときも、
  // どのアドレスから届いたかを見て、家の中のアドレスなら送る前に捨てる。それができるのは、裏側の通信が、
  // 自分の webRequest に見えるから。readFeeds そのものは裏の中にあって、ここからは呼べない。
  // だから、それが頼っている Chrome の動きを、裏側の中で同じ形で確かめる。
  // 13 でこのタブは外へ向かったので、新しいタブを開いて裏側を起こしてから、裏側につなぐ。
  await browser.send("Target.createTarget", { url: `chrome-extension://${extId}/newtab.html` });
  await sleep(1500);
  const worker = (await getJson("/json/list")).find((t: any) => t.type === "service_worker" && t.url.includes(extId));
  let seenIp = "（裏側が見つからない）";
  if (worker) {
    const sw = await cdp(worker.webSocketDebuggerUrl);
    seenIp = await sw.evaluate<string>(`
      (async () => {
        const feedUrl = ${JSON.stringify(`http://127.0.0.1:${fixtures.port}/feed.xml`)};
        let ip = "（知らせが来ない）";
        const listener = (details) => { if (details.url === feedUrl) ip = details.ip ?? "（ip が無い）"; };
        chrome.webRequest.onResponseStarted.addListener(listener, { urls: ["http://*/*", "https://*/*"], tabId: -1 });
        const res = await fetch(feedUrl, { credentials: "omit" });
        await res.text();
        for (let i = 0; i < 20 && ip.startsWith("（"); i++) await new Promise((r) => setTimeout(r, 25));
        chrome.webRequest.onResponseStarted.removeListener(listener);
        return ip;
      })()
    `);
    sw.close();
  }
  check(
    "the background's own fetches (pinned RSS) show the address they came from, so a private one can be refused",
    seenIp === "127.0.0.1",
    `見えたアドレス=${seenIp}`,
  );

  page.close();
  browser.close();
} catch (err) {
  console.error(`\n❌ ${err instanceof Error ? err.message : err}`);
  failures++;
} finally {
  chrome.kill("SIGKILL");
  fixtures.stop(true);
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

console.log(
  `\n${failures === 0 ? "\x1b[32mEXTENSION VERIFIED\x1b[0m" : `\x1b[31m${failures} check(s) failed\x1b[0m`}`,
);
process.exit(failures === 0 ? 0 : 1);

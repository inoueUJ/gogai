/**
 * Loads the built extension into a real (headless) Chrome and verifies the half
 * of the system the Bun harness can't reach:
 *
 *   1. the MV3 service worker registers,
 *   2. the new-tab override renders (the API-key screen on a fresh profile),
 *   3. the worker answers `subscribe` on the build port with a snapshot,
 *   4. `startBuild` with no API key fails cleanly with an error message,
 *   5. `chrome.history` is readable, so the `history` permission is real.
 *   5b. 前の形のページしか無いときは、作る画面が出る。その画面の帯からも、設定を開ける。
 *   6. 保存してある紙面を、拡張機能が自分で描く（枠は使わない）。上から今日の3本、サイトごとのセクション、クイズ。
 *      リンクは http と https だけ。セクションの見出しに、サイトのアイコン（favicon の権限が本物）。クイズの答えは押すと開く。
 *   6b. 見出しが1字でも200字でも、紙面の段の高さが変わらない。だから、下の段が毎日同じ場所にある。
 *      見出しは、単語の途中で折れない。
 *   7. 帯の検索窓が出ていて、chrome.search を呼べる（search の権限が本物）。リンクは、名前の付いたアイコン。
 *      「作り直す」は帯ではなく、紙面の上にある。
 *   8. 設定の「必ず読むページ」が、書いている途中から、読む行と読まない行を出す。
 *   9. ページに差し込むスクリプトが、送りながら投稿を集める。見えている分しか持たないタイムラインでも、
 *      通り過ぎた投稿が返る。ふつうのページでは、同じ記事を2回返さない。
 *   9b. 取るためのスクリプトが入ったページは、キーもクリックも受け付けない（窓を前に出して読むときの守り）。
 *  11. 裏側が自分で取りに行く通信（フィード）も、どのアドレスから届いたかが見える。家の中のアドレスを断る守りが、それに頼っている。
 *  10. 帯の検索窓に打って Enter を押すと、そのタブが検索結果へ向かう（外へは出さず、行き先だけ見る）。
 *
 * ここで確かめられないもの：キー入力がどの窓に向いているか、窓がほかの窓に隠れているか。
 * 画面なしの Chrome には、どちらも無い。画面のある Chrome で測った記録は docs/notes/14-pinned-pages.md にある。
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

/** 確かめ用のページを、この PC の中だけで出す（9 と 11 で使う）。外へは何も出さない。 */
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

  // ---- 5b. 前の形のページしか無いとき：作る画面が出て、そこからも設定を開ける -------------
  // にせのキーで、キーの入力画面を通り抜ける。自動作成は切るので、作る仕事は始まらない。
  await page.evaluate(`chrome.storage.local.set({
    apiKey: "sk-ant-placeholder",
    autoRebuild: false,
    homepageData: { code: "export default function PersonalizedHomepage() {}", timestamp: new Date().toISOString() },
  })`);
  await page.send("Page.reload");
  let intro = { make: false, settings: false, opened: false };
  for (let i = 0; i < 40 && !intro.make; i++) {
    await sleep(250);
    intro = JSON.parse(
      await page.evaluate<string>(`
        (async () => {
          const make = [...document.querySelectorAll("button")].some((b) => b.textContent.includes("今日のページを作る"));
          const button = [...document.querySelectorAll("header button")].find((b) => b.textContent.trim() === "設定");
          button?.click();
          await new Promise((r) => setTimeout(r, 200));
          const opened = Boolean(document.querySelector('textarea[aria-describedby~="pinned-urls-status"]'));
          [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "やめる")?.click();
          return JSON.stringify({ make, settings: Boolean(button), opened });
        })()
      `),
    );
  }
  check(
    "an old-format page is not drawn: the make-a-page screen shows, and the settings open from it",
    intro.make && intro.settings && intro.opened,
    `作るボタン=${intro.make} 設定ボタン=${intro.settings} 開いた=${intro.opened}`,
  );

  // ---- 6. 保存してある紙面を、拡張機能が自分で描く ------------------------------
  const entry = (url: string, headline: string, fresh: boolean) => ({
    url,
    headline,
    site: "news.ycombinator.com",
    siteName: "確かめ用ニュース",
    fresh,
  });
  const saved = {
    version: 2,
    builtAt: new Date().toISOString(),
    top: [entry("https://news.ycombinator.com/item?id=1", "確かめ用の1本目", true)],
    sections: [
      {
        site: "news.ycombinator.com",
        name: "確かめ用ニュース",
        items: [
          entry("https://news.ycombinator.com/item?id=1", "確かめ用の1本目", true),
          entry("javascript:alert(1)", "押せない記事", false),
          // 新しい記事が足りない席を埋める記事（前の日までに載せた記事か、古い記事）。薄く、日付つきで出る。
          { ...entry("https://news.ycombinator.com/item?id=2", "前に載せた記事", false), past: true, date: new Date(Date.now() - 8 * 86_400_000).toISOString() },
        ],
      },
    ],
    quiz: [
      { url: "https://news.ycombinator.com/item?id=1", site: "news.ycombinator.com", siteName: "確かめ用ニュース", question: "確かめ用の問い", answer: "確かめ用の答え" },
    ],
  };
  await page.evaluate(`chrome.storage.local.set({
    apiKey: "sk-ant-placeholder",
    autoRebuild: false,
    homepageData: { page: ${JSON.stringify(saved)}, timestamp: new Date().toISOString() },
  })`);
  await page.send("Page.reload");
  type Drawn = { frames: number; headings: string[]; sections: number; jsLinks: number; icons: number; drawn: number; answer: boolean; rows: number; past: number; pastDate: string; dimmed: boolean };
  let paper: Drawn | null = null;
  for (let i = 0; i < 40 && !paper; i++) {
    await sleep(250);
    paper = JSON.parse(
      await page.evaluate<string>(`
        (async () => {
          const root = document.querySelector(".paper");
          if (!root) return "null";
          const icons = [...root.querySelectorAll("img.source-icon")];
          await Promise.all(icons.map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
          [...root.querySelectorAll("button")].find((b) => b.textContent.includes("答えを見る"))?.click();
          await new Promise((r) => setTimeout(r, 100));
          const rows = [...root.querySelectorAll(".paper-sec li.entry")];
          const pastRows = rows.filter((li) => li.classList.contains("past"));
          const inkOf = (li) => (li ? getComputedStyle(li.querySelector(".entry-body")).color : "");
          return JSON.stringify({
            rows: rows.length,
            past: pastRows.length,
            pastDate: pastRows[0]?.querySelector("time")?.textContent ?? "",
            dimmed: pastRows.length > 0 && inkOf(pastRows[0]) !== inkOf(rows.find((li) => !li.classList.contains("past"))),
            frames: document.querySelectorAll("iframe").length,
            headings: [...root.querySelectorAll("h2, h3")].map((h) => h.textContent.trim()),
            sections: root.querySelectorAll(".paper-sec").length,
            jsLinks: root.querySelectorAll('a[href^="javascript:"]').length,
            icons: icons.length,
            drawn: icons.filter((img) => img.naturalWidth > 0).length,
            answer: root.textContent.includes("確かめ用の答え"),
          });
        })()
      `),
    ) as Drawn | null;
  }
  check(
    "the saved page is drawn by the extension itself, with no frame",
    paper !== null && paper.frames === 0 && paper.sections === 1,
    paper ? `枠=${paper.frames} セクション=${paper.sections}` : "紙面が見つからない",
  );
  check(
    "the page reads top to bottom: today's top, a section per site, then the quiz",
    JSON.stringify(paper?.headings) === JSON.stringify(["今日の1本", "確かめ用ニュース", "クイズ"]),
    paper?.headings.join(" / "),
  );
  check("only http(s) addresses become links on the page", paper?.jsLinks === 0);
  check(
    "section headings show the site's icon (the favicon permission is real)",
    paper !== null && paper.icons > 0 && paper.drawn === paper.icons,
    paper ? `アイコン=${paper.icons} 絵が出た=${paper.drawn}` : undefined,
  );
  check("a quiz answer opens when asked for", paper?.answer === true);
  check(
    "an article that fills an empty seat is on the page with the rest, dimmed, with its date",
    paper !== null && paper.rows === 3 && paper.past === 1 && /\d+月\d+日/.test(paper.pastDate) && paper.dimmed,
    paper ? `行=${paper.rows} 薄い記事=${paper.past} 日付=${paper.pastDate} 色が違う=${paper.dimmed}` : undefined,
  );

  // ---- 6b. 見出しの長さで、段の高さが変わらない。単語の途中で折れない -----------------
  // 6本の柱になる幅にする（それより狭い窓では、記事を折り返す）。紙面の写しの見出しを入れ替えて、測る。
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1470, height: 900, deviceScaleFactor: 1, mobile: false });
  const layout = JSON.parse(
    await page.evaluate<string>(`
      (() => {
        const paper = document.querySelector(".paper");
        const measure = (headline, read) => {
          const copy = paper.parentElement.appendChild(paper.cloneNode(true));
          for (const body of copy.querySelectorAll(".entry-body")) body.firstElementChild.textContent = headline;
          const result = read(copy);
          copy.remove();
          return result;
        };
        const heights = (copy) =>
          [...copy.querySelectorAll(".paper-top, .paper-sec")].map((el) => Math.round(el.getBoundingClientRect().height));
        // 2つの行にまたがった単語。どこで折れるかは字の幅で決まるので、行の頭を1字ずつずらして、いろいろな所で折らせる。
        const brokenWords = (copy) => {
          const headline = copy.querySelector(".paper-sec .headline");
          const text = headline.firstChild;
          const words = [...new Intl.Segmenter("ja", { granularity: "word" }).segment(text.data)];
          return [0, 1, 2, 3, 4, 5, 6, 7].flatMap((indent) => {
            headline.style.textIndent = indent + "em";
            return words
              .filter(({ index, segment }) => {
                const range = document.createRange();
                range.setStart(text, index);
                range.setEnd(text, index + segment.length);
                return new Set([...range.getClientRects()].map((rect) => rect.top)).size > 1;
              })
              .map(({ segment }) => segment);
          });
        };
        return JSON.stringify({
          short: measure("字", heights),
          long: measure("長い見出し".repeat(40), heights),
          broken: measure("新しいアプリが登場し、複数のエージェントを一覧できる画面が加わる", brokenWords),
        });
      })()
    `),
  ) as { short: number[]; long: number[]; broken: string[] };
  await page.send("Emulation.clearDeviceMetricsOverride");
  check(
    "a row is as tall with a one-letter headline as with a very long one, so the rows below stay put",
    layout.short.length === 2 && layout.short.join() === layout.long.join(),
    `1字=${layout.short.join("、")}px 200字=${layout.long.join("、")}px`,
  );
  check("a headline breaks between words, not inside one", layout.broken.length === 0, `割れた単語=${layout.broken.join("、") || "無し"}`);

  // ---- 7. 帯（検索窓）と、紙面の上の「作り直す」 -----------------------------------
  // 幅の狭い窓では、帯のアイコンをしまう。画面なしの Chrome の窓は狭いので、ここだけ広い窓にして測り、すぐ戻す。
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const shell = JSON.parse(
    await page.evaluate<string>(`
      (async () => {
        const header = document.querySelector("header");
        const head = document.querySelector(".sec-head");
        const hasRebuild = (el) => [...(el?.querySelectorAll("button") ?? [])].some((b) => b.textContent.includes("作り直す"));
        const links = [...document.querySelectorAll("header nav a")];
        const images = links.map((a) => a.querySelector("img"));
        await Promise.all(images.map((img) => (img && !img.complete ? new Promise((r) => { img.onload = img.onerror = r; }) : null)));
        return JSON.stringify({
          hasSearchBox: Boolean(header?.querySelector('input[type="search"]')),
          canSearch: typeof chrome.search?.query === "function",
          rebuildInHeader: hasRebuild(header),
          rebuildInHead: hasRebuild(head),
          links: links.length,
          named: links.filter((a) => a.getAttribute("aria-label") && a.title).length,
          drawn: images.filter((img) => img && img.naturalWidth > 0).length,
          text: links.map((a) => a.textContent.trim()).join(""),
        });
      })()
    `),
  ) as { hasSearchBox: boolean; canSearch: boolean; rebuildInHeader: boolean; rebuildInHead: boolean; links: number; named: number; drawn: number; text: string };
  await page.send("Emulation.clearDeviceMetricsOverride");
  await sleep(300);
  check("header shows a search box", shell.hasSearchBox);
  check("chrome.search is callable (search permission is real)", shell.canSearch);
  check("the rebuild button sits above the page, not in the header", shell.rebuildInHead && !shell.rebuildInHeader);
  check(
    "header: the links are site icons with names, not text",
    shell.links > 0 && shell.named === shell.links && shell.drawn === shell.links && shell.text === "",
    `リンク=${shell.links} 名前あり=${shell.named} 絵が出た=${shell.drawn}`,
  );

  // ---- 8. 設定：必ず読むページ ---------------------------------------------------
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
    "settings: pinned pages take feeds too, and there is no switch for bringing the window in front",
    pinnedStatus.help.includes("RSS") && !pinnedStatus.frontSwitch,
    `チェックが残っている=${pinnedStatus.frontSwitch}`,
  );

  // ---- 9. 送りながら投稿を集める -------------------------------------------------
  // lib/scraper.ts が窓を前に出して読むときと同じ順番：裏で開く、読み込みを待つ、表にする、差し込む。
  // （scraper.ts そのものは裏の中にあって、ここからは呼べない。確かめるのは、差し込むスクリプトの方。）
  // 画面なしの Chrome には「ほかの窓に隠れる」が無いので、表にしたタブは必ず見えている扱いになる。
  // 本物の画面で測った記録は docs/notes/14-pinned-pages.md にある。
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

  // ---- 9b. 取っている間、そのページは打てない、押せない ---------------------------
  // 窓を前に出して読むとき（必ず読むページの、フィードでないもの）、キー入力は取るための窓に向く。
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

  // ---- 10. 検索窓：打って Enter を押すと、このタブが検索結果へ向かう ----------------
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

  // ---- 11. フィードを取りに行った先の、アドレスが見える ----------------------------------
  // 必ず読むページのフィードは、拡張機能の裏側が自分で取りに行く（lib/scraper.ts の readFeeds）。そのときも、
  // どのアドレスから届いたかを見て、家の中のアドレスなら送る前に捨てる。それができるのは、裏側の通信が、
  // 自分の webRequest に見えるから。readFeeds そのものは裏の中にあって、ここからは呼べない。
  // だから、それが頼っている Chrome の動きを、裏側の中で同じ形で確かめる。
  // 10 でこのタブは外へ向かったので、新しいタブを開いて裏側を起こしてから、裏側につなぐ。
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
    "the background's own fetches (pinned feeds) show the address they came from, so a private one can be refused",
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

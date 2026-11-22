/**
 * 画面ありの Chrome で、取るための窓が「いま使っている窓」の邪魔をしないかを確かめる。
 *
 * pnpm extension:test（画面なし）では確かめられない。キー入力がどの窓に向いているかも、
 * 窓がほかの窓に隠れているかも、画面なしの Chrome には無いから。
 *
 * 確かめること。
 *   1. 裏に置く取り方（エージェントが選んだページ）：窓を作っても、その窓が前に出ない（キー入力を奪わない）。
 *   2. 前に出す取り方（必ず読むページのうち、RSS でないもの）：表にしたタブが、本当に「見えている」扱いになる。
 *   3. 取り終わって窓を閉じたら、キー入力が元の窓に戻る。
 *
 * 窓の作り方は、本番（lib/scraper.ts）と同じもの（lib/scraper-window.ts）を使う。
 *
 * 注意：別のプロフィールの Chrome が、40秒ほど前に出る。その間、キーボードとマウスに触らない
 * （触ると、キー入力の向き先が変わって、結果が狂う）。ふだんの Chrome には触らない。API も呼ばない。
 *
 * 動かし方：pnpm build && pnpm extension:focus
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scraperWindowOptions } from "../apps/extension/lib/scraper-window";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const EXT = join(import.meta.dir, "../apps/extension/.output/chrome-mv3");
const PORT = 9334;
/**
 * 裏に置く取り方を、何回くり返すか。奪うのは毎回ではないので、1回では見逃す。
 * 8回でも、まれにしか起きないものは見逃す（URL を渡さない作りで、12回のうち1回だった）。
 */
const ROUNDS = 8;

if (!existsSync(join(EXT, "manifest.json"))) {
  console.error(`No build at ${EXT}. Run: pnpm build`);
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), "hp-focus-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label: string, pass: boolean, extra?: string) => {
  console.log(`${pass ? "✅" : "❌"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!pass) failures++;
};

/** 取る相手の、確かめ用のページ。この PC の中だけで出す。 */
const fixtures = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () =>
    new Response("<!doctype html><title>確かめ用</title><body style='height:4000px'>確かめ用のページ</body>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
});
const target = `http://127.0.0.1:${fixtures.port}/`;

const chrome = spawn(
  CHROME,
  [
    "--no-first-run",
    "--no-default-browser-check",
    "--enable-unsafe-extension-debugging",
    "--window-size=900,600",
    "--window-position=80,80",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function getJson(path: string) {
  return (await fetch(`http://127.0.0.1:${PORT}${path}`)).json() as Promise<any>;
}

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
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      const ex = r.result?.exceptionDetails;
      if (ex) throw new Error(ex.exception?.description ?? JSON.stringify(ex));
      return r.result?.result?.value as T;
    },
  };
}

try {
  let version: any;
  for (let i = 0; i < 80 && !version; i++) {
    try {
      version = await getJson("/json/version");
    } catch {
      await sleep(250);
    }
  }
  if (!version) throw new Error("Chrome devtools endpoint never came up");
  console.log(`   ${version.Browser}（画面あり）\n`);

  const browser = await cdp(version.webSocketDebuggerUrl);
  const extId: string | undefined = (await browser.send("Extensions.loadUnpacked", { path: EXT })).result?.id;
  if (!extId) throw new Error("拡張機能を読み込めない");
  await sleep(1200);

  // 「いま使っている窓」の役。号外の新しいタブを開き、画面の中を押して、キー入力を向ける。
  const blank = (await getJson("/json/list")).find((t: any) => t.type === "page");
  const page = await cdp(blank.webSocketDebuggerUrl);
  await page.send("Page.enable");
  await page.send("Page.navigate", { url: `chrome-extension://${extId}/newtab.html` });
  await sleep(1800);
  await page.send("Page.bringToFront");
  const click = async () => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { type, x: 300, y: 300, button: "left", clickCount: 1 });
    }
    await sleep(300);
  };
  const run = <T>(body: string) => page.evaluate<string>(`(async () => { ${body} })()`).then((raw) => JSON.parse(raw) as T);
  await run(`
    globalThis.me = await chrome.windows.getCurrent();
    globalThis.wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Chrome が「前の窓が変わった」と知らせるたびに、どの窓かを書き留める。
    globalThis.focusLog = [];
    chrome.windows.onFocusChanged.addListener((id) => focusLog.push(id));
    globalThis.inside = async (tabId) =>
      (await chrome.scripting.executeScript({ target: { tabId }, func: () => document.visibilityState }))[0].result;
    return "1";
  `);

  await click();
  const ready = await run<boolean>(`return JSON.stringify(document.hasFocus());`);
  if (!ready) {
    // ここで向いていなければ、測っても意味が無い（別のアプリが前にある、など）。
    throw new Error("確かめ用の窓に、キー入力が向かなかった。ほかのアプリを触らずに、もう一度。");
  }

  // ---- 1. 裏に置く取り方：取るための窓が、前に出ない --------------------------
  // 数えるのは、Chrome の「前の窓が変わった」の知らせと、最後に前にいた窓。
  // 画面の document.hasFocus() では数えない。別のアプリが前に出た、などのほかの理由で入力が外れても
  // false になり、「取るための窓が奪った」と見分けられないから。そちらは、参考として数だけ出す。
  const quiet = JSON.stringify(scraperWindowOptions(false));
  let cameToFront = 0;
  let lostOtherwise = 0;
  for (let round = 0; round < ROUNDS; round++) {
    // 毎回、確かめ用の窓にキー入力が向いている所から始める。
    for (let tries = 0; tries < 4; tries++) {
      await click();
      if (await run<boolean>(`return JSON.stringify(document.hasFocus());`)) break;
      await run(`await chrome.windows.update(me.id, { focused: true }); await wait(700); return "1";`);
    }
    const r = await run<{ took: boolean; still: boolean }>(`
      focusLog.length = 0;
      const win = await chrome.windows.create(${quiet});
      const tab = await chrome.tabs.create({ url: ${JSON.stringify(target)}, active: false, windowId: win.id });
      await wait(1500);
      const still = document.hasFocus();
      const last = (await chrome.windows.getLastFocused()).id;
      const took = focusLog.includes(win.id) || last === win.id;
      await chrome.windows.remove(win.id);
      await wait(300);
      await chrome.windows.update(me.id, { focused: true });
      await wait(800);
      return JSON.stringify({ took, still });
    `);
    if (r.took) cameToFront++;
    else if (!r.still) lostOtherwise++;
  }
  check(
    "default: the scraper window never comes to the front of the window in use",
    cameToFront === 0,
    `${ROUNDS} 回のうち、取るための窓が前に出た ${cameToFront} 回（ほかの理由で入力が外れた ${lostOtherwise} 回）`,
  );

  // ---- 2. 前に出す取り方：表にしたタブが、見えている扱いになる ------------------
  await click();
  const front = await run<{ visibility: string; tookFocus: boolean; backAfterClose: boolean }>(`
    const win = await chrome.windows.create(${JSON.stringify(scraperWindowOptions(true))});
    const tab = await chrome.tabs.create({ url: ${JSON.stringify(target)}, active: false, windowId: win.id });
    await wait(1500);
    await chrome.tabs.update(tab.id, { active: true });
    await wait(900);
    const visibility = await inside(tab.id);
    const tookFocus = !document.hasFocus();
    await chrome.windows.remove(win.id);
    await wait(1200);
    return JSON.stringify({ visibility, tookFocus, backAfterClose: document.hasFocus() });
  `);
  check(
    "in front: the shown tab of the scraper window is really visible",
    front.visibility === "visible",
    `見え方=${front.visibility}、その間キー入力は${front.tookFocus ? "取るための窓に向く" : "元の窓のまま"}`,
  );

  // ---- 3. 窓を閉じたら、キー入力が元の窓に戻る ----------------------------------
  check("in front: closing the scraper window gives keyboard focus back", front.backAfterClose);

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

console.log(`\n${failures === 0 ? "\x1b[32mFOCUS VERIFIED\x1b[0m" : `\x1b[31m${failures} check(s) failed\x1b[0m`}`);
process.exit(failures === 0 ? 0 : 1);

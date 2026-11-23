import { isPrivateAddress, type BrowserBridge, type ScrapedPage } from "@gogai/agent-core";

import { cleanHtmlForLLM } from "./clean-html";
import { fetchFeed } from "./feed";
import { itemsFromHtml } from "./page-items";

type ScrapeReport = Awaited<ReturnType<BrowserBridge["getPageHtml"]>>;

/** What entrypoints/scraper.content.ts returns from inside the page. */
interface ScraperResult {
  url: string;
  title: string;
  html: string;
}

interface ScrapeOptions {
  loadDelay?: number; // Delay in ms after page load completes
  maxRetries?: number; // Maximum number of retry attempts
  retryDelay?: number; // Initial retry delay in ms
  timeout?: number; // Maximum time to wait for a page in ms
  extractTimeout?: number; // Maximum time for one content-script extraction in ms
  concurrentTabs?: number; // Number of tabs to process concurrently
  inFront?: boolean; // Bring the scraper window to the front so its pages are really visible
}

const DEFAULT_OPTIONS: Required<ScrapeOptions> = {
  loadDelay: 8000, // 8 seconds default delay after load
  maxRetries: 3,
  retryDelay: 1000, // 1 second initial retry delay
  timeout: 30000, // 30 seconds timeout
  extractTimeout: 20000, // 20 seconds per extraction attempt
  concurrentTabs: 3, // Process up to 3 tabs at once
  inFront: false, // Stay behind, out of the user's way
};

/**
 * The address the extension's own API requests connect to. A private one means a
 * proxy (or similar) sits in the path, so the address a scraped page arrives from
 * says nothing about the page's host and is not reported.
 */
let apiAddress: string | undefined;
browser.webRequest.onResponseStarted.addListener(
  (details) => {
    apiAddress = details.ip;
  },
  { urls: ["https://api.anthropic.com/*"], tabId: -1 },
);

/**
 * Scrape in a separate window so tabs don't flash in front of the user. By
 * default it stays behind and unfocused.
 *
 * 空のページ（about:blank）を渡す。URL を渡さないと、その窓に「新しいタブ」が開き、
 * focused: false でも前に出てキー入力を奪うことがあった（測って12回に1回。about:blank では0回）。
 * 裏の窓のタブは、表にしても「隠れている」扱いのまま。だから、隠れていると中身を出さないページは、
 * 前に出して読む（lib/read-pages.ts）。測った記録は docs/notes/14-pinned-pages.md。
 */
async function createScraperWindow(inFront: boolean): Promise<number> {
  const win = await browser.windows.create({
    url: "about:blank",
    focused: inFront,
    state: "normal",
    width: 1200,
    height: 800,
  });
  if (win?.id === undefined) throw new Error("Could not open the scraper window");
  return win.id;
}

/** A plain read of the DOM, used when the scrolling extraction doesn't finish. */
const SNAPSHOT_TIMEOUT_MS = 5000;

class TimeoutError extends Error {}

/** Reject if `promise` hasn't settled within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

/**
 * Run tasks one after another. A window shows one tab at a time, so the
 * "bring to front, scroll, read" step of each page has to take turns.
 */
function takeTurns() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task);
    last = run.catch(() => {});
    return run;
  };
}

async function scrapeUrl(
  url: string,
  windowId: number,
  opts: Required<ScrapeOptions>,
  addressOf: (tabId: number) => string | undefined,
  inTurn: ReturnType<typeof takeTurns>
): Promise<ScrapedPage | null> {
  let tabId: number | undefined;
  try {
    // Create a new tab in the scraper window
    const tab = await browser.tabs.create({
      url,
      active: false,
      windowId,
    });
    tabId = tab.id!;

    // Wait for the tab to load with timeout
    const loadComplete = await waitForTabLoad(tabId, opts.timeout);

    if (!loadComplete) {
      console.error(`Timeout waiting for ${url} to load`);
      return null;
    }

    // Additional delay for dynamic content
    await new Promise((resolve) => setTimeout(resolve, opts.loadDelay));

    // Try to extract content with retries
    let result: ScraperResult | null = null;
    let retryCount = 0;
    let currentDelay = opts.retryDelay;

    while (retryCount <= opts.maxRetries && !result) {
      try {
        // Scrolls to trigger lazy content, then returns { title, html }.
        // A page can stall the script indefinitely (throttled timers, a busy
        // main thread), and nothing else would ever end the build's scrape step.
        const target = tabId;
        const extract = () =>
          withTimeout(
            browser.scripting.executeScript({
              target: { tabId: target },
              files: ["/content-scripts/scraper.js"],
            }),
            opts.extractTimeout,
            `Extracting ${url}`
          );
        // A hidden page does not react to scrolling: content that loads or is
        // swapped in on scroll never appears (on an X list: 5 posts before the
        // scroll, 5 after; visible, the same pass collects 20). A page is only
        // visible as the shown tab of a window that is in front. So when the
        // window was brought to the front, show each tab for its scroll pass,
        // one at a time; the timeout starts with the turn, not the wait for it.
        // Behind, showing the tab changes nothing, so pages are read side by side.
        const injectionResults = opts.inFront
          ? await inTurn(async () => {
              await browser.tabs.update(target, { active: true }).catch(() => {});
              return extract();
            })
          : await extract();

        if (
          injectionResults &&
          injectionResults[0] &&
          injectionResults[0].result
        ) {
          result = injectionResults[0].result as ScraperResult;

          // Validate result has content
          if (!result.html || result.html.trim() === "") {
            result = null;
            throw new Error("Empty content extracted");
          }
        }
      } catch (error) {
        console.warn(`Attempt ${retryCount + 1} failed for ${url}:`, error);
        // A page that timed out will time out again; don't spend the budget twice.
        if (error instanceof TimeoutError) break;

        if (retryCount < opts.maxRetries) {
          // Wait before retry with exponential backoff
          await new Promise((resolve) => setTimeout(resolve, currentDelay));
          currentDelay *= 2; // Exponential backoff
        }
      }

      retryCount++;
    }

    // Fall back to the page as it stands, without the scroll pass, rather than
    // losing it: on a busy machine a background tab's timers can be throttled
    // far past the extraction budget.
    if (!result) {
      result = await withTimeout(
        browser.scripting.executeScript({
          target: { tabId },
          func: () => ({ url: location.href, title: document.title, html: document.body?.innerHTML ?? "" }),
        }),
        SNAPSHOT_TIMEOUT_MS,
        `Snapshotting ${url}`
      )
        .then((injection) => {
          const snapshot = injection?.[0]?.result as ScraperResult | undefined;
          return snapshot?.html?.trim() ? snapshot : null;
        })
        .catch(() => null);
    }

    // The address of the document just extracted.
    const ip = addressOf(tabId);

    if (result) {
      // リンクは、着いたページの場所を基準に、絶対の URL に直してから渡す。
      // エージェントはそれを写し、号外は同じ HTML から抜き出した記事と突き合わせる。
      const html = cleanHtmlForLLM(result.html, result.url || url);
      return {
        url,
        finalUrl: result.url,
        ip,
        title: result.title,
        html,
        items: itemsFromHtml(html),
      };
    } else {
      console.error(
        `Failed to extract content from ${url} after ${opts.maxRetries} retries`
      );
      return null;
    }
  } catch (error) {
    console.error(`Failed to scrape ${url}:`, error);
    return null;
  } finally {
    // Close the tab, even if it already went away.
    if (tabId !== undefined) await browser.tabs.remove(tabId).catch(() => {});
  }
}

/**
 * Load each URL in the user's real (logged-in) browser and return sanitized HTML,
 * reporting failures rather than dropping them — the model needs to know which
 * of the pages it asked for didn't come back.
 */
export async function scrapeUrls(
  urls: string[],
  options?: ScrapeOptions
): Promise<ScrapeReport> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const pages: ScrapedPage[] = [];
  const failed: ScrapeReport["failed"] = [];

  // Create a separate window for scraping
  const windowId = await createScraperWindow(opts.inFront);

  // Before any tab loads: the address each tab's document was served from, last response wins.
  // Keyed by tab and read only for the scraper's own tabs: a windowId filter matches nothing
  // here, since these events report no windowId.
  const addresses = new Map<number, string | undefined>();
  const recordAddress = (details: { tabId: number; ip?: string }) => {
    addresses.set(details.tabId, details.ip);
  };
  const direct = apiAddress !== undefined && !isPrivateAddress(apiAddress);
  if (direct) {
    browser.webRequest.onResponseStarted.addListener(recordAddress, {
      urls: ["http://*/*", "https://*/*"],
      types: ["main_frame"],
    });
  }
  const addressOf = (tabId: number) => addresses.get(tabId);

  try {
    // Keep up to `concurrentTabs` pages loading at once; a slow page holds up
    // only its own slot, not a whole batch.
    const results: (ScrapedPage | null)[] = new Array(urls.length).fill(null);
    let next = 0;
    // Pages still load side by side; only the scroll-and-read step takes turns.
    const inTurn = takeTurns();
    const worker = async () => {
      while (next < urls.length) {
        const i = next++;
        const url = urls[i];
        if (url !== undefined) results[i] = await scrapeUrl(url, windowId, opts, addressOf, inTurn);
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrentTabs, urls.length) }, worker));

    urls.forEach((url, i) => {
      const page = results[i];
      if (page) pages.push(page);
      else failed.push({ url, reason: "時間内に読み込めなかったか、中身を取り出せなかった" });
    });
  } finally {
    browser.webRequest.onResponseStarted.removeListener(recordAddress);
    // Close the scraper window
    try {
      await browser.windows.remove(windowId);
    } catch (error) {
      console.error("Failed to close scraper window:", error);
    }
  }

  return { pages, failed };
}

/**
 * 使う人が「必ず読むページ」に貼った URL を、まず RSS として読んでみる（lib/feed.ts）。窓は開かない。
 * RSS でなかった URL は rest で返す。呼んだ側が、ブラウザで開く。
 *
 * ページと同じく、どのアドレスから届いたかを見る。外向きの名前が家の中のアドレスを指していたら、
 * orchestrator が、送る前に捨てる（止める場所3）。拡張機能が自分で取りに行く分は、タブではなく
 * 裏側（tabId -1）の通信として見える。上の、API のアドレスを覚える仕組みと同じ見え方。
 */
export async function readFeeds(urls: string[]): Promise<ScrapeReport & { rest: string[] }> {
  const pages: ScrapedPage[] = [];
  const failed: ScrapeReport["failed"] = [];
  const rest: string[] = [];

  // 着いた URL ごとの、つないだアドレス。転送されたら、最後に着いた先で見る。
  const addresses = new Map<string, string | undefined>();
  const recordAddress = (details: { url: string; ip?: string }) => {
    addresses.set(details.url, details.ip);
  };
  const direct = apiAddress !== undefined && !isPrivateAddress(apiAddress);
  if (direct) {
    browser.webRequest.onResponseStarted.addListener(recordAddress, {
      urls: ["http://*/*", "https://*/*"],
      tabId: -1,
    });
  }

  try {
    const results = await Promise.all(urls.map((url) => fetchFeed(url)));
    for (const [i, result] of results.entries()) {
      const url = urls[i]!;
      if (result.kind === "page") {
        rest.push(url);
      } else if (result.kind === "failed") {
        failed.push({ url, reason: result.reason });
      } else {
        // 「どこから届いたか」の知らせは、取り終わるより少し遅れて届くことがある。少しだけ待つ。
        for (let n = 0; direct && n < 10 && !addresses.has(result.finalUrl); n++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        pages.push({
          url,
          finalUrl: result.finalUrl,
          ip: addresses.get(result.finalUrl),
          title: result.title,
          html: result.html,
          kind: "feed",
          items: result.items,
        });
      }
    }
  } finally {
    browser.webRequest.onResponseStarted.removeListener(recordAddress);
  }

  return { pages, failed, rest };
}

async function waitForTabLoad(
  tabId: number,
  timeout: number
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let timeoutId: ReturnType<typeof setTimeout>;

    const listener = (changedTabId: number, changeInfo: { status?: string }) => {
      if (changedTabId === tabId && changeInfo.status === "complete") {
        browser.tabs.onUpdated.removeListener(listener);
        clearTimeout(timeoutId);
        resolve(true);
      }
    };

    // Set timeout
    timeoutId = setTimeout(() => {
      browser.tabs.onUpdated.removeListener(listener);
      resolve(false);
    }, timeout);

    browser.tabs.onUpdated.addListener(listener);

    // The tab may have finished loading before the listener was attached.
    browser.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === "complete") listener(tabId, { status: "complete" });
      })
      .catch(() => {});
  });
}

import { describe, expect, test } from "bun:test";

import type { ScrapedPage } from "@gogai/agent-core";

import { readPages, type PageReaders } from "../apps/extension/lib/read-pages";

const page = (url: string, kind?: "feed"): ScrapedPage => ({ url, title: url, html: "<p>ok</p>", ...(kind ? { kind } : {}) });

/**
 * にせの読み手。何をどの順に頼まれたかを、calls に残す。
 * feeds に入っている URL だけが RSS として読め、broken に入っている URL は「RSS だと名乗ったのに読めない」。
 */
function readers(feeds: string[] = [], broken: string[] = []) {
  const calls: string[] = [];
  const impl: PageReaders = {
    async readFeeds(urls) {
      calls.push(`feeds:${urls.join(",")}`);
      return {
        pages: urls.filter((url) => feeds.includes(url)).map((url) => page(url, "feed")),
        failed: urls.filter((url) => broken.includes(url)).map((url) => ({ url, reason: "feed: HTTP 404" })),
        rest: urls.filter((url) => !feeds.includes(url) && !broken.includes(url)),
      };
    },
    async scrape(urls, inFront) {
      calls.push(`${inFront ? "front" : "back"}:start:${urls.join(",")}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      calls.push(`${inFront ? "front" : "back"}:end`);
      return { pages: urls.map((url) => page(url)), failed: [] };
    },
  };
  return { calls, impl };
}

const FEED = "https://zenn.test/feed";
const LIST = "https://x.test/i/lists/1";
const CHOSEN = "https://news.test/";

describe("readPages", () => {
  test("pinned RSS is read directly, a pinned page in front, and the agent's pages behind", async () => {
    const { calls, impl } = readers([FEED]);
    const result = await readPages([CHOSEN, FEED, LIST], [FEED, LIST], impl);
    expect(calls).toEqual([
      `feeds:${FEED},${LIST}`, // 必ず読むページだけを、RSS として試す
      `front:start:${LIST}`, // RSS でなかった必ず読むページだけを、前の窓で
      "front:end",
      `back:start:${CHOSEN}`, // 前の窓を閉じてから、裏の窓を開く
      "back:end",
    ]);
    // 頼まれた順のまま返す。RSS だったものには印が付く。
    expect(result.pages.map((p) => [p.url, p.kind ?? "page"])).toEqual([
      [CHOSEN, "page"],
      [FEED, "feed"],
      [LIST, "page"],
    ]);
  });

  test("with nothing pinned, no RSS is tried and no window comes to the front (as in Thariq's version)", async () => {
    const { calls, impl } = readers();
    await readPages([CHOSEN], [], impl);
    expect(calls).toEqual([`back:start:${CHOSEN}`, "back:end"]);
  });

  test("when every pinned URL is RSS, no window comes to the front at all", async () => {
    const { calls, impl } = readers([FEED]);
    await readPages([FEED, CHOSEN], [FEED], impl);
    expect(calls.some((call) => call.startsWith("front"))).toBe(false);
  });

  test("a pinned URL that claimed to be RSS but failed is reported, and not opened in the browser", async () => {
    const { calls, impl } = readers([], [FEED]);
    const result = await readPages([FEED], [FEED], impl);
    expect(calls).toEqual([`feeds:${FEED}`]);
    expect(result).toEqual({ pages: [], failed: [{ url: FEED, reason: "feed: HTTP 404" }] });
  });
});

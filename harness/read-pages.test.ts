import { describe, expect, test } from "bun:test";

import type { ScrapedPage } from "@gogai/agent-core";

import { readPages, type PageReaders } from "../apps/extension/lib/read-pages";

const page = (url: string): ScrapedPage => ({ url, title: url, html: "<p>ok</p>" });

/** にせの読み手。何をどの順に頼まれたかを、calls に残す。 */
function readers() {
  const calls: string[] = [];
  const impl: PageReaders = {
    async scrape(urls, inFront) {
      calls.push(`${inFront ? "front" : "back"}:start:${urls.join(",")}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      calls.push(`${inFront ? "front" : "back"}:end`);
      return { pages: urls.map((url) => page(url)), failed: [] };
    },
  };
  return { calls, impl };
}

const LIST = "https://x.test/i/lists/1";
const CHOSEN = "https://news.test/";

describe("readPages", () => {
  test("a pinned page is read in front, and the agent's pages behind, after the front window closes", async () => {
    const { calls, impl } = readers();
    const result = await readPages([CHOSEN, LIST], [LIST], impl);
    expect(calls).toEqual([
      `front:start:${LIST}`,
      "front:end",
      `back:start:${CHOSEN}`, // 前の窓を閉じてから、裏の窓を開く
      "back:end",
    ]);
    // 頼まれた順のまま返す。
    expect(result.pages.map((p) => p.url)).toEqual([CHOSEN, LIST]);
  });

  test("with nothing pinned, no window comes to the front (as in Thariq's version)", async () => {
    const { calls, impl } = readers();
    await readPages([CHOSEN], [], impl);
    expect(calls).toEqual([`back:start:${CHOSEN}`, "back:end"]);
  });
});

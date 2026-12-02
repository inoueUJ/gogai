import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MAX_PINNED_URLS } from "@gogai/agent-core";
import { PinnedList } from "../apps/extension/entrypoints/newtab/components/PinnedList";

const draw = (urls: string[], blockedSites: string[] = []) =>
  renderToStaticMarkup(
    createElement(PinnedList, { urls, blockedSites, onChange: () => {}, iconFor: (url: string) => `icon:${url}` }),
  );

describe("PinnedList", () => {
  const html = draw(["https://blog.test/feed", "https://social.test/lists/1/", "https://mail.test/inbox"], ["mail.test"]);

  test("one row per URL, in the order given, each with its number", () => {
    expect(html.match(/<li /g)).toHaveLength(3);
    expect(html.indexOf("blog.test/feed")).toBeLessThan(html.indexOf("social.test/lists/1"));
    expect(html).toContain('<span class="pin-num">1</span>');
    expect(html).toContain('<span class="pin-num">3</span>');
    expect(html).toContain(`3 / ${MAX_PINNED_URLS}`);
  });

  test("borrows the icon of the site's top page, not of the feed itself", () => {
    expect(html).toContain('src="icon:https://blog.test/"');
  });

  test("shows the URL without the scheme and the trailing slash, and keeps the whole URL on hover", () => {
    expect(html).toContain('<span class="pin-url" title="https://social.test/lists/1/">social.test/lists/1</span>');
  });

  test("a page on the blocked list keeps its row, and says it will not be read", () => {
    expect(html).toContain("mail.test/inbox");
    expect(html).toContain("「読まないサイト」に入っている。読まない。");
    expect(html.match(/pin-problem/g)).toHaveLength(1);
  });

  test("each row can be moved and removed by name", () => {
    expect(html).toContain('aria-label="1番目の blog.test/feed を並べ替える。上下の矢印キーで動く"');
    expect(html).toContain('aria-label="blog.test/feed を消す"');
  });

  test("with nothing pinned, there is no list, only the box to add", () => {
    const empty = draw([]);
    expect(empty).not.toContain("<ul");
    expect(empty).toContain(`0 / ${MAX_PINNED_URLS}`);
    expect(empty).toContain("URL を貼る");
  });

  test("when full, the box to add is closed", () => {
    const full = draw(Array.from({ length: MAX_PINNED_URLS }, (_, i) => `https://example.org/page/${i}`));
    expect(full).toMatch(/<input[^>]*disabled=""/);
  });

  test("a row is not draggable until its grip is held: the URL stays selectable", () => {
    expect(html).not.toContain('draggable="true"');
  });
});

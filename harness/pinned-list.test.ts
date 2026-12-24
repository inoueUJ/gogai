import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MAX_PINNED_URLS, type PinnedEntry, type PinnedInfo } from "@gogai/agent-core";
import { PinnedList } from "../apps/extension/entrypoints/newtab/components/PinnedList";

const url = (value: string): PinnedEntry => ({ kind: "url", url: value });
const draw = (entries: PinnedEntry[], blockedSites: string[] = [], info: PinnedInfo = {}) =>
  renderToStaticMarkup(
    createElement(PinnedList, { entries, info, blockedSites, onChange: () => {}, iconFor: (page: string) => `icon:${page}` }),
  );

describe("PinnedList", () => {
  const html = draw(
    [url("https://blog.test/feed"), url("https://social.test/lists/1/"), url("https://mail.test/inbox")],
    ["mail.test"],
  );

  test("one row per URL, in the order given, each with its number", () => {
    expect(html.match(/class="pin-row"/g)).toHaveLength(3);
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
    expect(html).toContain('aria-label="blog.test/feed を並べ替える。上下の矢印キーで動く"');
    expect(html).toContain('aria-label="blog.test/feed を消す"');
  });

  test("with nothing pinned, there is no list, only the box to add and the button for a group", () => {
    const empty = draw([]);
    expect(empty).not.toContain("<ul");
    expect(empty).toContain(`0 / ${MAX_PINNED_URLS}`);
    expect(empty).toContain("URL を貼る");
    expect(empty).toContain("枠を作る");
  });

  test("links to the feed directory in a new tab, so unsaved rows are not lost", () => {
    for (const drawn of [html, draw([])]) {
      expect(drawn).toContain('<a href="https://tsumami.uziuzi.dev/" target="_blank" rel="noopener noreferrer">');
    }
  });

  test("when full, the box to add is closed", () => {
    const full = draw(Array.from({ length: MAX_PINNED_URLS }, (_, i) => url(`https://example.org/page/${i}`)));
    expect(full).toMatch(/<input[^>]*disabled=""/);
  });

  test("nothing is draggable until its grip is held: the URL and the name stay selectable", () => {
    expect(html).not.toContain('draggable="true"');
  });
});

describe("PinnedList with groups", () => {
  const html = draw([
    url("https://first.test/"),
    { kind: "group", id: "g0", name: "会社A", urls: ["https://blog.test/feed", "https://dev.test/feed"] },
    { kind: "group", id: "g1", name: "", urls: [] },
    url("https://last.test/"),
  ]);

  test("a group is one place in the order: its rows carry no number of their own", () => {
    // 外側の順位は、札、枠、枠、札の 1〜4。枠の中の札は、番号が空。
    expect(html.match(/<span class="pin-num">\d+<\/span>/g)).toEqual([
      '<span class="pin-num">1</span>',
      '<span class="pin-num">2</span>',
      '<span class="pin-num">3</span>',
      '<span class="pin-num">4</span>',
    ]);
    expect(html.match(/<span class="pin-num"><\/span>/g)).toHaveLength(2);
  });

  test("the group shows its name in a box that can be rewritten, and how many pages it joins", () => {
    expect(html).toMatch(/<input[^>]*class="pin-group-name"[^>]*value="会社A"/);
    expect(html).toContain("2つを1つのセクションに");
  });

  test("the rows of a group sit inside it, in order", () => {
    const group = html.slice(html.indexOf('value="会社A"'), html.indexOf('value=""'));
    expect(group.indexOf("blog.test/feed")).toBeGreaterThan(-1);
    expect(group.indexOf("blog.test/feed")).toBeLessThan(group.indexOf("dev.test/feed"));
    expect(group).not.toContain("last.test");
  });

  test("an empty group says where to drop a row, and a nameless one is still called something", () => {
    expect(html).toContain("ここに札を入れる");
    expect(html).toContain('aria-label="枠「名前の無い枠」をほどく。中の札は残る"');
  });

  test("the count is of pages, not of rows and groups", () => {
    expect(html).toContain(`4 / ${MAX_PINNED_URLS}`);
  });
});

describe("PinnedList with what the last build learned", () => {
  const entries: PinnedEntry[] = [
    url("https://blog.test/feed"),
    url("https://social.test/lists/1/"),
    url("https://new.test/"),
    url("https://mail.test/inbox"),
    { kind: "group", id: "g0", name: "枠", urls: ["https://dev.test/feed"] },
  ];
  // 鍵は、比べるための形にそろえた URL（末尾の / は無い）。
  const info: PinnedInfo = {
    "https://blog.test/feed": { name: "ブログ", kind: "feed" },
    "https://social.test/lists/1": { name: "ソーシャル", kind: "page" },
    "https://mail.test/inbox": { name: "メール", kind: "page" },
    "https://dev.test/feed": { name: "開発のブログ", kind: "feed" },
  };
  const html = draw(entries, ["mail.test"], info);
  /** その URL の札1枚分。 */
  const rowOf = (label: string) => html.split('<li class="pin-row"').find((row) => row.includes(`>${label}</span>`)) ?? "";

  test("a page that was read shows its name above the URL, and how it is read", () => {
    const feed = rowOf("blog.test/feed");
    expect(feed).toContain('<span class="pin-name">ブログ</span><span class="pin-url sub" title="https://blog.test/feed">blog.test/feed</span>');
    expect(feed).toContain('class="pin-kind feed"');
    expect(feed).toContain(">フィード</span>");
  });

  test("a page that opens a window says so, whatever the spelling of its URL", () => {
    const page = rowOf("social.test/lists/1");
    expect(page).toContain('<span class="pin-name">ソーシャル</span>');
    expect(page).toContain('class="pin-kind page"');
    expect(page).toContain(">窓が開く</span>");
  });

  test("a page not read yet shows only its URL, as before", () => {
    const fresh = rowOf("new.test");
    expect(fresh).toContain('<span class="pin-url" title="https://new.test/">new.test</span>');
    expect(fresh).not.toContain("pin-name");
    expect(fresh).not.toContain("pin-kind");
  });

  test("a page that will not be read keeps its name, but does not claim a window will open", () => {
    const blocked = rowOf("mail.test/inbox");
    expect(blocked).toContain('<span class="pin-name">メール</span>');
    expect(blocked).toContain("読まない。");
    expect(blocked).not.toContain("pin-kind");
  });

  test("rows inside a group show the same", () => {
    const inside = rowOf("dev.test/feed");
    expect(inside).toContain('<span class="pin-name">開発のブログ</span>');
    expect(inside).toContain('class="pin-kind feed"');
  });
});

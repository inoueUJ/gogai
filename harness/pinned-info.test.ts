import { describe, expect, test } from "bun:test";
import { pinnedInfoFor, readPinnedInfo, rememberPinnedInfo, siteNamer, type PageSource } from "@gogai/agent-core";

const source = (url: string, site: string, extra: Partial<PageSource> = {}): PageSource => ({
  url,
  site,
  title: `${site} の題名`,
  pinned: true,
  items: [],
  ...extra,
});

const FEED = "https://blog.test/feed";
const LIST = "https://social.test/lists/1/";
const SOURCES = [source(FEED, "blog.test", { kind: "feed" }), source(LIST, "social.test")];
/** AI が名前を付けたのは、social.test だけ。 */
const nameOf = siteNamer({ names: { "social.test": "ソーシャル" }, items: [] }, SOURCES);

describe("rememberPinnedInfo", () => {
  test("remembers, for each pinned page that was read, the name the paper uses and how it was read", () => {
    expect(rememberPinnedInfo(undefined, [FEED, LIST], SOURCES, nameOf)).toEqual({
      // AI が名前を付けなかったサイトは、フィードの題名。
      "https://blog.test/feed": { name: "blog.test の題名", kind: "feed" },
      // 鍵は、末尾の / を取った形。
      "https://social.test/lists/1": { name: "ソーシャル", kind: "page" },
    });
  });

  test("a page with no name from the AI and no feed is called by its host", () => {
    const plain = [source("https://plain.test/", "plain.test")];
    const info = rememberPinnedInfo(undefined, ["https://plain.test/"], plain, siteNamer({ names: {}, items: [] }, plain));
    expect(info).toEqual({ "https://plain.test": { name: "plain.test", kind: "page" } });
  });

  test("the name is of the site the page ended up on, when it was redirected", () => {
    const moved = [source(FEED, "moved.test", { kind: "feed" })];
    const info = rememberPinnedInfo(undefined, [FEED], moved, siteNamer({ names: { "moved.test": "引っ越し先" }, items: [] }, moved));
    expect(info["https://blog.test/feed"]).toEqual({ name: "引っ越し先", kind: "feed" });
  });

  test("a page that could not be read this time keeps what was known; one never read has nothing", () => {
    const before = { "https://blog.test/feed": { name: "前の名前", kind: "feed" } };
    const info = rememberPinnedInfo(before, [FEED, LIST, "https://never.test/"], [SOURCES[1]!], nameOf);
    expect(info).toEqual({
      "https://blog.test/feed": { name: "前の名前", kind: "feed" },
      "https://social.test/lists/1": { name: "ソーシャル", kind: "page" },
    });
  });

  test("a page read again replaces what was known: a page that became a feed says feed", () => {
    const before = { "https://blog.test/feed": { name: "前の名前", kind: "page" } };
    expect(rememberPinnedInfo(before, [FEED], SOURCES, nameOf)["https://blog.test/feed"]).toEqual({ name: "blog.test の題名", kind: "feed" });
  });

  test("forgets pages that are no longer pinned, and pages that were read but never pinned", () => {
    const before = { "https://gone.test/feed": { name: "消したページ", kind: "feed" } };
    expect(rememberPinnedInfo(before, [LIST], SOURCES, nameOf)).toEqual({
      "https://social.test/lists/1": { name: "ソーシャル", kind: "page" },
    });
    expect(rememberPinnedInfo(before, [], SOURCES, nameOf)).toEqual({});
  });

  test("a long or broken-up name is tidied to one short line", () => {
    const long = [source(FEED, "blog.test", { kind: "feed", title: `長い\n  題名${"あ".repeat(200)}` })];
    const { name } = rememberPinnedInfo(undefined, [FEED], long, siteNamer({ names: {}, items: [] }, long))["https://blog.test/feed"]!;
    expect(name).toStartWith("長い 題名");
    expect(name.length).toBe(60);
  });
});

describe("readPinnedInfo and pinnedInfoFor", () => {
  test("what was saved in a broken shape is treated as nothing", () => {
    expect(readPinnedInfo("cached")).toEqual({});
    expect(readPinnedInfo(null)).toEqual({});
    expect(readPinnedInfo([{ name: "配列", kind: "feed" }])).toEqual({});
    expect(
      readPinnedInfo({
        "https://ok.test": { name: "よい", kind: "feed", extra: 1 },
        "https://no-name.test": { name: "", kind: "feed" },
        "https://bad-kind.test": { name: "種類が変", kind: "window" },
        "https://not-object.test": "字",
        "https://null.test": null,
      }),
    ).toEqual({ "https://ok.test": { name: "よい", kind: "feed" } });
  });

  test("looks a page up whatever the spelling of its URL", () => {
    const info = { "https://social.test/lists/1": { name: "ソーシャル", kind: "page" as const } };
    expect(pinnedInfoFor(info, "https://social.test/lists/1/#top")?.name).toBe("ソーシャル");
    expect(pinnedInfoFor(info, "https://other.test/")).toBeUndefined();
  });

  test("a URL is never mistaken for a name every object has", () => {
    expect(pinnedInfoFor({}, "constructor")).toBeUndefined();
    expect(pinnedInfoFor({}, "toString")).toBeUndefined();
  });
});

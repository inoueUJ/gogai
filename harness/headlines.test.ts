import { describe, expect, test } from "bun:test";
import {
  HEADLINE_SOURCE_DAYS,
  MAX_HEADLINES_PER_SOURCE,
  headlineLookup,
  headlinedBefore,
  keptPosts,
  readHeadlines,
  rememberHeadlines,
  rememberedHeadline,
  type AgentPage,
  type CatalogItem,
  type PageSource,
} from "@gogai/agent-core";

/** この時計での 2026年12月7日 8:00。 */
const now = new Date(2026, 11, 7, 8, 0);
const daysLater = (days: number) => new Date(2026, 11, 7 + days, 8, 0);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

const FEED = "https://blog.test/feed";
const feed = (items: CatalogItem[], url = FEED): PageSource => ({ url, site: "blog.test", title: "ブログ", kind: "feed", pinned: true, items });
const wrote = (...items: AgentPage["items"]): AgentPage => ({ names: {}, items });

describe("rememberHeadlines", () => {
  const sources = [
    feed([
      { url: "https://blog.test/a", date: hoursAgo(2), title: "A" },
      { url: "https://blog.test/b", date: hoursAgo(5), title: "B" },
    ]),
  ];

  test("remembers what the agent wrote today, per source, with the day it was written", () => {
    const memory = rememberHeadlines(undefined, { sources, agent: wrote({ url: "https://blog.test/a", headline: "Aの見出し", who: "Aさん" }), now });
    expect(memory).toEqual({
      [FEED]: {
        readDay: "2026-12-07",
        items: { "https://blog.test/a": { headline: "Aの見出し", who: "Aさん", day: "2026-12-07", date: hoursAgo(2) } },
      },
    });
  });

  test("an article the agent did not write is not remembered, so it is handed over again next time", () => {
    const memory = rememberHeadlines(undefined, { sources, agent: wrote({ url: "https://blog.test/a", headline: "Aの見出し" }), now });
    expect(rememberedHeadline(memory, FEED, "https://blog.test/b")).toBeUndefined();
  });

  test("a pinned page's posts are remembered with their facts, because a post scrolls off the page", () => {
    const list: PageSource = {
      url: "https://social.test/list", site: "social.test", title: "リスト", pinned: true,
      items: [
        { url: "https://social.test/p/1", date: hoursAgo(2), image: "https://pics.test/a.jpg", person: true },
        { url: "https://social.test/p/2", date: hoursAgo(3) },
        { url: "https://social.test/about" },
      ],
    };
    const agent = wrote(
      { url: "https://social.test/p/1", headline: "投稿1", who: "Aさん" },
      { url: "https://social.test/about", headline: "日時が無い" },
    );
    const memory = rememberHeadlines(undefined, { sources: [list], agent, now });
    const expected = [{ url: "https://social.test/p/1", image: "https://pics.test/a.jpg", person: true, date: hoursAgo(2) }];
    expect(keptPosts(memory)("https://social.test/list/")).toEqual(expected);
    expect(headlineLookup(memory)(list.url, "https://social.test/p/1")).toMatchObject({ headline: "投稿1", who: "Aさん" });
    // 保存して読み直しても同じ。次の日、ページから消えていても残る。
    const saved = readHeadlines(JSON.parse(JSON.stringify(memory)));
    const next = rememberHeadlines(saved, { sources: [{ ...list, items: [] }], agent: wrote(), now: daysLater(1) });
    expect(keptPosts(next)(list.url)).toEqual(expected);
    // 履歴から選んで開いただけのページは、覚えない。
    expect(rememberHeadlines(undefined, { sources: [{ ...list, pinned: false }], agent, now })).toEqual({});
    // フィードの記事は、ここには出ない。
    expect(keptPosts(rememberHeadlines(undefined, { sources, agent: wrote({ url: "https://blog.test/a", headline: "A" }), now }))(FEED)).toEqual([]);
  });

  test("an undated article of an opened page is not remembered", () => {
    const page: PageSource = { url: "https://page.test/", site: "page.test", title: "ページ", pinned: true, items: [{ url: "https://page.test/p" }] };
    const memory = rememberHeadlines(undefined, { sources: [page], agent: wrote({ url: "https://page.test/p", headline: "ページの記事" }), now });
    expect(memory).toEqual({});
  });

  test("a headline from an earlier day is kept when the agent writes nothing for it today", () => {
    const first = rememberHeadlines(undefined, { sources, agent: wrote({ url: "https://blog.test/a", headline: "きのうの見出し" }), now });
    const second = rememberHeadlines(first, { sources, agent: wrote(), now: daysLater(1) });
    expect(second[FEED]!.readDay).toBe("2026-12-08");
    expect(second[FEED]!.items["https://blog.test/a"]).toEqual({ headline: "きのうの見出し", day: "2026-12-07", date: hoursAgo(2) });
  });

  test("the unit is the feed, not the section: the same article is remembered under each feed that has it", () => {
    const other = "https://other.test/feed";
    const both = [feed([{ url: "https://blog.test/a" }]), feed([{ url: "https://blog.test/a" }], other)];
    const memory = rememberHeadlines(undefined, { sources: both, agent: wrote({ url: "https://blog.test/a", headline: "同じ記事" }), now });
    expect(Object.keys(memory)).toEqual([FEED, other]);
    expect(rememberedHeadline(memory, other, "https://blog.test/a")?.headline).toBe("同じ記事");
  });

  test(`keeps the newest ${MAX_HEADLINES_PER_SOURCE} per source, and never drops one that is in today's window`, () => {
    // きのうまでに、35件の見出しを書いた。新しい方が番号の小さい記事。
    const old: CatalogItem[] = Array.from({ length: 35 }, (_, i) => ({ url: `https://blog.test/old-${i}`, date: hoursAgo(100 + i) }));
    let memory = rememberHeadlines(undefined, {
      sources: [feed(old)],
      agent: wrote(...old.map((item) => ({ url: item.url, headline: item.url }))),
      now: daysLater(-1),
    });
    expect(Object.keys(memory[FEED]!.items)).toHaveLength(MAX_HEADLINES_PER_SOURCE);

    // 今日の窓には、一番古い記事（old-29）と、新しい記事が1件。
    const window: CatalogItem[] = [{ url: "https://blog.test/new", date: hoursAgo(1) }, old[29]!];
    memory = rememberHeadlines(memory, { sources: [feed(window)], agent: wrote({ url: "https://blog.test/new", headline: "新しい記事" }), now });
    const kept = Object.keys(memory[FEED]!.items);
    expect(kept).toHaveLength(MAX_HEADLINES_PER_SOURCE);
    expect(kept).toContain("https://blog.test/new");
    expect(kept).toContain("https://blog.test/old-29");
    // 押し出されたのは、窓に無い記事のうち、一番古いもの。
    expect(kept).not.toContain("https://blog.test/old-28");
  });

  test(`forgets a source that was not read for more than ${HEADLINE_SOURCE_DAYS} days, and keeps one read within them`, () => {
    const memory = rememberHeadlines(undefined, { sources, agent: wrote({ url: "https://blog.test/a", headline: "Aの見出し" }), now });
    const elsewhere = [feed([{ url: "https://other.test/x" }], "https://other.test/feed")];
    const within = rememberHeadlines(memory, { sources: elsewhere, agent: wrote(), now: daysLater(HEADLINE_SOURCE_DAYS) });
    expect(Object.keys(within)).toContain(FEED);
    const after = rememberHeadlines(memory, { sources: elsewhere, agent: wrote(), now: daysLater(HEADLINE_SOURCE_DAYS + 1) });
    expect(Object.keys(after)).toEqual(["https://other.test/feed"]);
  });
});

describe("headlinedBefore", () => {
  const memory = rememberHeadlines(undefined, {
    sources: [feed([{ url: "https://blog.test/a" }])],
    agent: wrote({ url: "https://blog.test/a", headline: "Aの見出し" }),
    now,
  });
  const entry = rememberedHeadline(memory, FEED, "https://blog.test/a");

  test("a headline written today does not count: rebuilding today hands today's articles to the agent again", () => {
    expect(headlinedBefore(entry, now)).toBe(false);
    expect(headlinedBefore(entry, new Date(2026, 11, 7, 23, 59))).toBe(false);
  });

  test("from the next day on it counts, so the article is not handed over again", () => {
    expect(headlinedBefore(entry, daysLater(1))).toBe(true);
  });

  test("no headline: not written before", () => {
    expect(headlinedBefore(undefined, now)).toBe(false);
  });
});

describe("reading the saved headlines", () => {
  test("the feed's URL is compared without its trailing slash and #", () => {
    const memory = rememberHeadlines(undefined, {
      sources: [feed([{ url: "https://blog.test/a" }], "https://blog.test/feed/")],
      agent: wrote({ url: "https://blog.test/a/", headline: "Aの見出し" }),
      now,
    });
    expect(headlineLookup(memory)("https://blog.test/feed#top", "https://blog.test/a")?.headline).toBe("Aの見出し");
  });

  test("a broken saved value reads as nothing; broken parts are skipped", () => {
    expect(readHeadlines("cached")).toEqual({});
    expect(readHeadlines(null)).toEqual({});
    expect(readHeadlines([1, 2])).toEqual({});
    expect(
      readHeadlines({
        [FEED]: {
          readDay: "2026-12-07",
          items: {
            "https://blog.test/a": { headline: "読める", day: "2026-12-07" },
            "https://blog.test/b": { headline: "", day: "2026-12-07" },
            "https://blog.test/c": { headline: "日が無い" },
            "https://blog.test/d": "字",
          },
        },
        "https://no-day.test/feed": { items: {} },
        "https://not-an-object.test/feed": 3,
      }),
    ).toEqual({ [FEED]: { readDay: "2026-12-07", items: { "https://blog.test/a": { headline: "読める", day: "2026-12-07" } } } });
  });

  test("a name every object has, like constructor, is not a remembered headline", () => {
    expect(rememberedHeadline({}, "constructor", "toString")).toBeUndefined();
    expect(rememberedHeadline({ [FEED]: { readDay: "2026-12-07", items: {} } }, FEED, "constructor")).toBeUndefined();
  });
});

import { describe, expect, test } from "bun:test";
import {
  FRESH_DAYS,
  MAX_ITEMS_PER_SECTION,
  SHOWN_DAYS_KEPT,
  buildPageModel,
  parseAgentPage,
  rememberShown,
  shownDaysAgo,
  urlKey,
  type AgentPage,
  type CatalogItem,
  type PageSource,
} from "@gogai/agent-core";

/** この時計での 2026年11月23日 8:00。 */
const now = new Date(2026, 10, 23, 8, 0);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const source = (url: string, site: string, items: CatalogItem[], extra: Partial<PageSource> = {}): PageSource => ({
  url,
  site,
  title: site,
  pinned: false,
  items,
  ...extra,
});

// 号外が読んだもの。中身は作りもの。
const SOURCES: PageSource[] = [
  // 履歴から（読んだ順は、ニュースが先）
  source("https://news.test/", "news.test", [
    { url: "https://news.test/n1" }, // 日付が無い
    { url: "https://news.test/n2", date: hoursAgo(5) },
  ]),
  source("https://blog.test/", "blog.test", [
    { url: "https://blog.test/b1", date: hoursAgo(10) },
    { url: "https://news.test/n2", date: hoursAgo(5) }, // ニュースと同じ記事
  ]),
  // 必ず読むページ（貼った順は、フィードが先）
  source("https://social.test/list", "social.test", [
    { url: "https://social.test/p/1", date: hoursAgo(1), image: "https://pics.test/a.jpg", person: true },
    { url: "https://social.test/p/2", date: hoursAgo(3) },
  ], { pinned: true }),
  source("https://feed.test/feed", "feed.test", [
    { url: "https://feed.test/z1", date: hoursAgo(2), image: "https://feed.test/z1.png" },
    { url: "https://feed.test/z2", date: hoursAgo(80) }, // 3日より古い
    { url: "https://feed.test/z3", date: hoursAgo(61) }, // 週末をはさんだ月曜の、金曜の記事
  ], { pinned: true, kind: "feed", title: "フィードの名前" }),
];

const PINNED = ["https://feed.test/feed", "https://social.test/list"];
const HISTORY = ["blog.test", "news.test"]; // よく見る順

// AI の判断。衝撃度の高い順。
const AGENT: AgentPage = {
  names: { "social.test": "ソーシャル" },
  items: [
    { url: "https://social.test/p/1", headline: "投稿1", who: "Aさん", quiz: { question: "問い1", answer: "答え1" } },
    { url: "https://news.test/n1", headline: "日付の無い記事", quiz: { question: "問いn1", answer: "答えn1" } },
    { url: "https://feed.test/z1", headline: "フィードの記事", quiz: { question: "問いz1", answer: "答えz1" } },
    { url: "https://news.test/n2", headline: "2つのサイトにある記事" },
    { url: "https://blog.test/b1", headline: "ブログの記事" },
    { url: "https://feed.test/z2", headline: "古い記事" },
    { url: "https://made-up.test/?q=secret", headline: "作った URL" },
    { url: "https://social.test/p/2", headline: "投稿2" },
    { url: "https://feed.test/z3", headline: "金曜の記事" },
  ],
};

const build = (previous = new Map<string, number>()) =>
  buildPageModel({ agent: AGENT, sources: SOURCES, pinned: PINNED, historyOrder: HISTORY, previous, now });
/** 前の日までに載せた記事。初めて載せてから何日たったか。 */
const shownBefore = (url: string, days: number) => new Map([[urlKey(url)!, days]]);

describe("buildPageModel", () => {
  const { page, dropped } = build();
  const sections = page.sections.map((s) => [s.site, s.items.map((e) => e.headline)]);

  test("sections: pinned sites in the order they were pinned, then history sites by visits", () => {
    expect(page.sections.map((s) => s.site)).toEqual(["feed.test", "social.test", "blog.test", "news.test"]);
  });

  test("inside a section: new items first, in the agent's order, then the undated ones", () => {
    expect(sections).toEqual([
      ["feed.test", ["フィードの記事", "金曜の記事"]],
      ["social.test", ["投稿1", "投稿2"]],
      ["blog.test", ["2つのサイトにある記事", "ブログの記事"]],
      ["news.test", ["2つのサイトにある記事", "日付の無い記事"]],
    ]);
  });

  test("an article found on two sites shows in both sections", () => {
    expect(page.sections.filter((s) => s.items.some((e) => e.url === "https://news.test/n2"))).toHaveLength(2);
  });

  test(`drops a URL the pages did not contain, and a dated item older than ${FRESH_DAYS} days`, () => {
    expect(dropped).toEqual([
      `${FRESH_DAYS}日より古い：https://feed.test/z2`,
      "読んだページに無い URL：https://made-up.test/?q=secret",
    ]);
  });

  test("an article from before the weekend is still new on Monday", () => {
    const friday = page.sections[0]!.items.find((e) => e.headline === "金曜の記事");
    expect(friday?.fresh).toBe(true);
  });

  test("today's top 3: the first three new items in the agent's order, never an undated one", () => {
    expect(page.top.map((e) => e.headline)).toEqual(["投稿1", "フィードの記事", "2つのサイトにある記事"]);
    expect(page.top.every((e) => e.fresh)).toBe(true);
  });

  test("a quiz only for a section's #1, when it is new and the agent wrote one", () => {
    expect(page.quiz.map((q) => [q.siteName, q.question])).toEqual([
      ["フィードの名前", "問いz1"],
      ["ソーシャル", "問い1"],
    ]);
  });

  test("facts come from what was read: the picture and whether it is a person", () => {
    const post = page.sections[1]!.items[0]!;
    expect([post.image, post.person, post.who]).toEqual(["https://pics.test/a.jpg", true, "Aさん"]);
  });

  test("names: the agent's name, else the feed's title, else the host", () => {
    expect(page.sections.map((s) => s.name)).toEqual(["フィードの名前", "ソーシャル", "blog.test", "news.test"]);
  });

  test(`at most ${MAX_ITEMS_PER_SECTION} items in a section`, () => {
    const items = Array.from({ length: 9 }, (_, i) => ({ url: `https://many.test/${i}`, date: hoursAgo(1) }));
    const { page } = buildPageModel({
      agent: { names: {}, items: items.map((item, i) => ({ url: item.url, headline: `記事${i}` })) },
      sources: [source("https://many.test/", "many.test", items)],
      pinned: [],
      historyOrder: [],
      previous: new Map(),
      now,
    });
    expect(page.sections[0]!.items).toHaveLength(MAX_ITEMS_PER_SECTION);
  });

  test("an article shown on an earlier day is not new: it moves down and leaves the top and the quiz", () => {
    const { page } = build(shownBefore("https://social.test/p/1", 1));
    expect(page.sections[1]!.items.map((e) => e.headline)).toEqual(["投稿2", "投稿1"]);
    expect(page.top.map((e) => e.headline)).not.toContain("投稿1");
    expect(page.quiz.map((q) => q.question)).not.toContain("問い1");
  });

  test(`an article shown ${FRESH_DAYS} days ago leaves the page, even one without a date`, () => {
    const { page, dropped } = build(shownBefore("https://news.test/n1", FRESH_DAYS));
    expect(page.sections.flatMap((s) => s.items.map((e) => e.headline))).not.toContain("日付の無い記事");
    expect(dropped).toContain(`載せてから${FRESH_DAYS}日たった：https://news.test/n1`);
  });

  test("counts how many of the shown articles were on an earlier day's page", () => {
    expect(build().repeated).toBe(0);
    expect(build(shownBefore("https://social.test/p/1", 1)).repeated).toBe(1);
    // 2つのサイトのセクションに出る記事は、2つと数える（枠を2つ使っている）。
    expect(build(shownBefore("https://news.test/n2", 2)).repeated).toBe(2);
  });
});

describe("articles on one page, told apart by #", () => {
  // 更新履歴のように、全部の版が1つのページにあり、#v3 のような印で分かれる。
  const log = source("https://log.test/feed.xml", "log.test", [
    { url: "https://log.test/changes#v3", date: hoursAgo(2) },
    { url: "https://log.test/changes#v2", date: hoursAgo(26) },
    { url: "https://log.test/changes#v1", date: hoursAgo(80) },
  ], { pinned: true, kind: "feed" });
  const buildLog = (items: AgentPage["items"], previous = new Map<string, number>()) =>
    buildPageModel({ agent: { names: {}, items }, sources: [log], pinned: [log.url], historyOrder: [], previous, now });

  test("a new version is a new article, even after an older version was shown", () => {
    const { page, dropped } = buildLog(
      [{ url: "https://log.test/changes#v3", headline: "版3" }],
      shownBefore("https://log.test/changes#v2", FRESH_DAYS),
    );
    expect(page.top.map((e) => e.headline)).toEqual(["版3"]);
    expect(dropped).toEqual([]);
  });

  test("versions can show together, each with its own date", () => {
    const { page, dropped } = buildLog([
      { url: "https://log.test/changes#v3", headline: "版3" },
      { url: "https://log.test/changes#v2", headline: "版2" },
      { url: "https://log.test/changes#v1", headline: "版1" },
    ]);
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["版3", "版2"]);
    expect(dropped).toEqual([`${FRESH_DAYS}日より古い：https://log.test/changes#v1`]);
  });
});

describe("the articles shown on earlier days", () => {
  const { page } = build();
  const yesterday = new Date(2026, 10, 22, 7, 0);

  test("today's own articles never count as shown before (rebuilding today keeps them on top)", () => {
    const history = rememberShown([], page, now);
    expect(shownDaysAgo(history, now).size).toBe(0);
    expect(shownDaysAgo(history, new Date(2026, 10, 24, 7, 0)).get(urlKey("https://feed.test/z1")!)).toBe(1);
  });

  test("counts the days from the first day an article was shown", () => {
    let history: unknown = [];
    for (const day of [21, 22]) history = rememberShown(history, page, new Date(2026, 10, day, 7));
    expect(shownDaysAgo(history, now).get(urlKey("https://feed.test/z1")!)).toBe(2);
    // 月の変わり目も、日の数で数える。
    expect(shownDaysAgo(history, new Date(2026, 11, 1, 7)).get(urlKey("https://feed.test/z1")!)).toBe(10);
  });

  test(`keeps ${SHOWN_DAYS_KEPT} days, and reads nothing from a broken saved value`, () => {
    let history: unknown = "cached";
    for (let d = 0; d < SHOWN_DAYS_KEPT + 3; d++) history = rememberShown(history, page, new Date(2026, 10, 10 + d, 7));
    expect((history as unknown[]).length).toBe(SHOWN_DAYS_KEPT);
    expect(shownDaysAgo("cached", now).size).toBe(0);
    expect(shownDaysAgo(rememberShown([], page, yesterday), now).size).toBeGreaterThan(0);
  });
});

describe("parseAgentPage", () => {
  test("reads JSON, also inside a ```json fence", () => {
    const json = JSON.stringify({ items: [{ url: "https://a.test/1", headline: "見出し" }] });
    expect(parseAgentPage(json)?.page.items).toHaveLength(1);
    expect(parseAgentPage("書いた。\n```json\n" + json + "\n```")?.page.items).toHaveLength(1);
  });

  test("keeps what it can read, and says what it dropped", () => {
    const parsed = parseAgentPage(
      JSON.stringify({
        names: { "www.A.test": "エー", "b.test": 3 },
        items: [{ url: "https://a.test/1", headline: "  見出し \n 1 " }, { url: "https://a.test/2" }, { headline: "URL が無い" }, "字"],
      }),
    )!;
    expect(parsed.page).toEqual({ names: { "a.test": "エー" }, items: [{ url: "https://a.test/1", headline: "見出し 1" }] });
    expect(parsed.problems).toHaveLength(3);
  });

  test("not JSON, or no items: nothing", () => {
    expect(parseAgentPage("紙面を書いた。")).toBeNull();
    expect(parseAgentPage('{"names":{}}')).toBeNull();
  });
});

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
  type KeptPosts,
  type KnownHeadlines,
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
    { url: "https://blog.test/b0", date: hoursAgo(90) }, // 開いたページの、3日より古い記事
  ]),
  // 必ず読むページ（貼った順は、フィードが先）
  source("https://social.test/list", "social.test", [
    { url: "https://social.test/p/1", date: hoursAgo(1), image: "https://pics.test/a.jpg", person: true },
    { url: "https://social.test/p/2", date: hoursAgo(3) },
  ], { pinned: true }),
  source("https://feed.test/feed", "feed.test", [
    { url: "https://feed.test/z1", date: hoursAgo(2), image: "https://feed.test/z1.png" },
    { url: "https://feed.test/z2", date: hoursAgo(80) }, // 3日より古い。フィードの記事なので、捨てずに席を埋める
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
    { url: "https://blog.test/b0", headline: "ブログの古い記事" },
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

  test("inside a section: new items first, in the agent's order, then the undated ones, then a feed's old ones", () => {
    expect(sections).toEqual([
      ["feed.test", ["フィードの記事", "金曜の記事", "古い記事"]],
      ["social.test", ["投稿1", "投稿2"]],
      ["blog.test", ["2つのサイトにある記事", "ブログの記事"]],
      ["news.test", ["2つのサイトにある記事", "日付の無い記事"]],
    ]);
  });

  test("an article found on two sites shows in both sections", () => {
    expect(page.sections.filter((s) => s.items.some((e) => e.url === "https://news.test/n2"))).toHaveLength(2);
  });

  test(`drops a URL the pages did not contain, and an opened page's item older than ${FRESH_DAYS} days`, () => {
    expect(dropped).toEqual([
      "読んだページに無い URL：https://made-up.test/?q=secret",
      `${FRESH_DAYS}日より古い：https://blog.test/b0`,
    ]);
  });

  test(`a feed's article older than ${FRESH_DAYS} days is not dropped: it fills a seat below the new ones, marked as past, with its date`, () => {
    const old = page.sections[0]!.items.at(-1)!;
    expect([old.headline, old.fresh, old.past, old.date]).toEqual(["古い記事", false, true, hoursAgo(80)]);
    expect(page.sections[0]!.items.slice(0, 2).map((e) => e.past)).toEqual([undefined, undefined]);
    expect(page.top.map((e) => e.headline)).not.toContain("古い記事");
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

  test("an article shown on an earlier day is not new: it moves down, is marked as past, and leaves the top and the quiz", () => {
    const { page } = build(shownBefore("https://social.test/p/1", 1));
    expect(page.sections[1]!.items.map((e) => e.headline)).toEqual(["投稿2", "投稿1"]);
    expect(page.sections[1]!.items.map((e) => [e.fresh, e.past])).toEqual([[true, undefined], [false, true]]);
    expect(page.top.map((e) => e.headline)).not.toContain("投稿1");
    expect(page.quiz.map((q) => q.question)).not.toContain("問い1");
  });

  test(`an opened page's article shown ${FRESH_DAYS} days ago leaves the page, even one without a date`, () => {
    const { page, dropped } = build(shownBefore("https://news.test/n1", FRESH_DAYS));
    expect(page.sections.flatMap((s) => s.items.map((e) => e.headline))).not.toContain("日付の無い記事");
    expect(dropped).toContain(`載せてから${FRESH_DAYS}日たった：https://news.test/n1`);
  });

  test(`a feed's article shown ${FRESH_DAYS} days ago stays, as a past one below the rest`, () => {
    const { page, dropped } = build(shownBefore("https://feed.test/z1", FRESH_DAYS));
    // まだ載せていない記事（金曜の記事）が先。席を埋める記事は、新しい順。
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["金曜の記事", "フィードの記事", "古い記事"]);
    expect(dropped).not.toContain(`載せてから${FRESH_DAYS}日たった：https://feed.test/z1`);
    // 1位が、前に載せた記事ではなくなる。新しい1位（金曜の記事）には、AI がクイズを付けていない。
    expect(page.quiz.map((q) => q.question)).not.toContain("問いz1");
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
    expect(page.sections[0]!.items.map((e) => [e.headline, e.date])).toEqual([
      ["版3", hoursAgo(2)],
      ["版2", hoursAgo(26)],
      ["版1", hoursAgo(80)],
    ]);
    expect(dropped).toEqual([]);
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

describe("buildPageModel with groups", () => {
  const withGroups = (groups: Array<{ name: string; urls: string[] }>, sources = SOURCES, pinned = PINNED) =>
    buildPageModel({ agent: AGENT, sources, pinned, groups, historyOrder: HISTORY, previous: new Map(), now });
  const titles = (page: ReturnType<typeof withGroups>["page"]) => page.sections.map((s) => [s.site, s.items.map((e) => e.headline)]);

  // 必ず読むページの2つ（フィードと、SNS のリスト）を、1つの枠に入れる。
  const both = [{ name: "まとめ", urls: ["https://feed.test/feed", "https://social.test/list"] }];

  test("the pages of a group make one section, under the group's name, where its first page was pinned", () => {
    const { page } = withGroups(both);
    expect(page.sections.map((s) => [s.site, s.name])).toEqual([
      ["group:0", "まとめ"],
      ["blog.test", "blog.test"],
      ["news.test", "news.test"],
    ]);
  });

  test("inside a group the choice is the same as in any section: fresh first, in the agent's order", () => {
    const { page } = withGroups(both);
    // AI の順は、投稿1、フィードの記事、投稿2、金曜の記事。フィードの3日より古い記事は、枠でも、残りの席を埋める。
    expect(titles(page)[0]).toEqual(["group:0", ["投稿1", "フィードの記事", "投稿2", "金曜の記事", "古い記事"]]);
  });

  test("each article keeps the site it came from, and the group lists those sites for its heading", () => {
    const { page } = withGroups(both);
    const group = page.sections[0]!;
    expect(group.sites).toEqual(["social.test", "feed.test"]);
    expect(group.items.map((e) => [e.site, e.siteName])).toEqual([
      ["social.test", "ソーシャル"],
      ["feed.test", "フィードの名前"],
      ["social.test", "ソーシャル"],
      ["feed.test", "フィードの名前"],
      ["feed.test", "フィードの名前"],
    ]);
    expect(page.sections[1]!.sites).toBeUndefined();
  });

  test("the quiz of a group borrows the icon of the article's own site", () => {
    const { page } = withGroups(both);
    expect(page.quiz[0]).toEqual({ url: "https://social.test/p/1", site: "social.test", siteName: "まとめ", question: "問い1", answer: "答え1" });
  });

  test("a group takes its place among the pinned sites by its first page", () => {
    const { page } = withGroups([{ name: "あとの枠", urls: ["https://social.test/list/"] }]);
    // 貼った順は、フィードが先。枠は、SNS のリストがあった2番目。URL の末尾の / は見ない。
    expect(page.sections.map((s) => s.site)).toEqual(["feed.test", "group:0", "blog.test", "news.test"]);
  });

  test("a group joins pages, not sites: another page of the same site keeps the site's own section", () => {
    const sources = [
      ...SOURCES,
      source("https://social.test/other", "social.test", [
        { url: "https://social.test/p/9", date: hoursAgo(4) },
        { url: "https://social.test/p/2", date: hoursAgo(3) }, // 枠に入れたページにもある投稿
      ]),
    ];
    const agent: AgentPage = { ...AGENT, items: [...AGENT.items, { url: "https://social.test/p/9", headline: "投稿9" }] };
    const { page } = buildPageModel({ agent, sources, pinned: PINNED, groups: both, historyOrder: HISTORY, previous: new Map(), now });
    const bySection = new Map(page.sections.map((s) => [s.site, s.items.map((e) => e.headline)]));
    expect(bySection.get("group:0")).toEqual(["投稿1", "フィードの記事", "投稿2", "金曜の記事", "古い記事"]);
    expect(bySection.get("social.test")).toEqual(["投稿2", "投稿9"]);
  });

  test("a pinned page that was redirected to another site still lands in its group", () => {
    // 貼ったのは feed.test のフィード。着いた先は moved.test。サイトで見分けていたら、枠から外れる。
    const sources = SOURCES.map((s) => (s.url === "https://feed.test/feed" ? { ...s, site: "moved.test" } : s));
    const { page } = withGroups(both, sources);
    expect(page.sections.map((s) => s.site)).toEqual(["group:0", "blog.test", "news.test"]);
    expect(page.sections[0]!.sites).toEqual(["social.test", "moved.test"]);
  });

  test("a group holds no more than any section, however many pages it joins", () => {
    const feeds = ["a", "b", "c"].map((n) =>
      source(`https://${n}.test/feed`, `${n}.test`, [1, 2, 3].map((i) => ({ url: `https://${n}.test/${i}`, date: hoursAgo(i) })), { pinned: true, kind: "feed" }),
    );
    const agent: AgentPage = { names: {}, items: feeds.flatMap((f) => f.items.map((item) => ({ url: item.url, headline: item.url }))) };
    const urls = feeds.map((f) => f.url);
    const { page } = buildPageModel({ agent, sources: feeds, pinned: urls, groups: [{ name: "三つ", urls }], historyOrder: [], previous: new Map(), now });
    expect(page.sections).toHaveLength(1);
    expect(page.sections[0]!.items).toHaveLength(MAX_ITEMS_PER_SECTION);
  });

  test("with no groups, or a group whose pages were not read, nothing changes", () => {
    const plain = build().page;
    expect(withGroups([]).page.sections).toEqual(plain.sections);
    expect(withGroups([{ name: "読まなかった", urls: ["https://unread.test/"] }]).page.sections).toEqual(plain.sections);
  });
});

describe("a feed's articles: the agent does not choose them", () => {
  // フィードの窓に入った記事は、AI が書いたかどうかに関係なく、紙面の候補になる。
  const FEED = "https://quiet.test/feed";
  const feed = (items: CatalogItem[], extra: Partial<PageSource> = {}) =>
    source(FEED, "quiet.test", items, { pinned: true, kind: "feed", title: "静かなブログ", ...extra });
  const buildFeed = (
    sources: PageSource[],
    items: AgentPage["items"],
    more: { previous?: Map<string, number>; headlines?: KnownHeadlines; names?: Record<string, string>; groups?: Array<{ name: string; urls: string[] }> } = {},
  ) =>
    buildPageModel({
      agent: { names: {}, items },
      sources,
      pinned: sources.map((s) => s.url),
      historyOrder: [],
      previous: new Map(),
      now,
      ...more,
    });
  /** 号外が覚えている見出し。出どころと記事で引く。 */
  const remembered = (known: Record<string, string>): KnownHeadlines => (sourceUrl, key) =>
    sourceUrl === FEED && known[key] ? { headline: known[key]! } : undefined;

  test("an article the agent did not write today still shows, with the headline 号外 remembers", () => {
    const { page, untitled } = buildFeed(
      [feed([{ url: "https://quiet.test/a", date: hoursAgo(100), title: "Original A" }])],
      [],
      { headlines: remembered({ "https://quiet.test/a": "覚えていた見出し" }) },
    );
    expect(page.sections[0]!.items.map((e) => [e.headline, e.past])).toEqual([["覚えていた見出し", true]]);
    expect(untitled).toBe(0);
    // 今日 AI が順位を付けていない記事は、今日の3本にもクイズにも入らない。
    expect([page.top, page.quiz]).toEqual([[], []]);
  });

  test("with no headline at all it shows under its original title, and is counted as untitled", () => {
    const { page, untitled } = buildFeed([feed([{ url: "https://quiet.test/a", date: hoursAgo(1), title: "  Original   title " }])], []);
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["Original title"]);
    expect(untitled).toBe(1);
  });

  test("today's headline wins over the remembered one; with neither headline nor title it cannot show", () => {
    const { page } = buildFeed(
      [feed([{ url: "https://quiet.test/a", date: hoursAgo(1), title: "Original A" }, { url: "https://quiet.test/b", date: hoursAgo(2) }])],
      [{ url: "https://quiet.test/a", headline: "今日の見出し" }],
      { headlines: remembered({ "https://quiet.test/a": "きのうの見出し" }) },
    );
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["今日の見出し"]);
  });

  test(`the ${MAX_ITEMS_PER_SECTION} seats: not shown yet first (today's rank, then newest), then past ones, newest first`, () => {
    const items: CatalogItem[] = [
      { url: "https://quiet.test/new-unranked", date: hoursAgo(3), title: "まだ渡していない記事" },
      { url: "https://quiet.test/new-low", date: hoursAgo(1), title: "t" },
      { url: "https://quiet.test/new-high", date: hoursAgo(20), title: "t" },
      { url: "https://quiet.test/shown", date: hoursAgo(30), title: "t" },
      { url: "https://quiet.test/old-1", date: hoursAgo(200), title: "t" },
      { url: "https://quiet.test/old-2", date: hoursAgo(100), title: "t" },
      { url: "https://quiet.test/old-3", date: hoursAgo(300), title: "t" },
    ];
    const known = remembered(Object.fromEntries(["shown", "old-1", "old-2", "old-3"].map((n) => [`https://quiet.test/${n}`, `覚えた ${n}`])));
    const { page, repeated } = buildFeed(
      [feed(items)],
      [
        { url: "https://quiet.test/new-high", headline: "上の記事" },
        { url: "https://quiet.test/new-low", headline: "下の記事" },
      ],
      { headlines: known, previous: shownBefore("https://quiet.test/shown", 1) },
    );
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["上の記事", "下の記事", "まだ渡していない記事", "覚えた shown", "覚えた old-2"]);
    expect(page.sections[0]!.items.map((e) => Boolean(e.past))).toEqual([false, false, false, true, true]);
    expect(page.top.map((e) => e.headline)).toEqual(["上の記事", "下の記事"]);
    expect(repeated).toBe(1);
  });

  test("an article without a date sits below the dated new ones; one from the future counts as undated", () => {
    const { page } = buildFeed(
      [feed([
        { url: "https://quiet.test/undated", title: "t" },
        { url: "https://quiet.test/future", date: new Date(now.getTime() + 5 * 24 * 3_600_000).toISOString(), title: "t" },
        { url: "https://quiet.test/dated", date: hoursAgo(50), title: "t" },
      ])],
      [
        { url: "https://quiet.test/undated", headline: "日付なし" },
        { url: "https://quiet.test/future", headline: "先の日付" },
        { url: "https://quiet.test/dated", headline: "日付あり" },
      ],
    );
    expect(page.sections[0]!.items.map((e) => [e.headline, e.fresh, e.date])).toEqual([
      ["日付あり", true, hoursAgo(50)],
      ["日付なし", false, undefined],
      ["先の日付", false, undefined],
    ]);
    expect(page.top.map((e) => e.headline)).toEqual(["日付あり"]);
  });

  test("each source with something not shown yet gets a seat first, so a busy feed cannot push a quiet one out", () => {
    const busy = source("https://busy.test/feed", "busy.test", [1, 2, 3, 4, 5, 6].map((i) => ({ url: `https://busy.test/${i}`, date: hoursAgo(i), title: "t" })), { pinned: true, kind: "feed" });
    const quiet = feed([{ url: "https://quiet.test/only", date: hoursAgo(40), title: "t" }]);
    // AI の順位は、細かい知らせの多いフィードの6件が上、静かなフィードの1件が一番下。
    const agentItems = [...busy.items.map((item, i) => ({ url: item.url, headline: `細かい知らせ${i + 1}` })), { url: "https://quiet.test/only", headline: "静かなブログの記事" }];
    const groups = [{ name: "まとめ", urls: [busy.url, quiet.url] }];

    const { page } = buildFeed([busy, quiet], agentItems, { groups });
    // 静かなフィードの1件が席を取り、並びは順位の順に戻る（1位が先頭）。
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["細かい知らせ1", "細かい知らせ2", "細かい知らせ3", "細かい知らせ4", "静かなブログの記事"]);

    // 枠に入れなければ、別のセクション。席を取り合わない。
    const apart = buildFeed([busy, quiet], agentItems).page;
    expect(apart.sections.map((s) => s.items.length)).toEqual([MAX_ITEMS_PER_SECTION, 1]);

    // 前の日までに載せた記事しか無い出どころは、先に席を取らない。
    const shown = buildFeed([busy, quiet], agentItems, { groups, previous: shownBefore("https://quiet.test/only", 1) }).page;
    expect(shown.sections[0]!.items.map((e) => e.headline)).toEqual(["細かい知らせ1", "細かい知らせ2", "細かい知らせ3", "細かい知らせ4", "細かい知らせ5"]);
  });

  test("an article that is in a feed and on an opened page of the same section is a feed article: never dropped for its age", () => {
    const article = { url: "https://quiet.test/a", date: hoursAgo(100) };
    const { page, dropped } = buildFeed(
      [source("https://quiet.test/", "quiet.test", [article]), feed([{ ...article, title: "Original A" }])],
      [{ url: "https://quiet.test/a", headline: "古いが、フィードの記事" }],
    );
    expect(page.sections[0]!.items.map((e) => [e.headline, e.past])).toEqual([["古いが、フィードの記事", true]]);
    expect(dropped).toEqual([]);
  });

  test("counts what the agent was given and what it wrote", () => {
    const { feeds, untitled } = buildFeed(
      [feed(
        [
          { url: "https://quiet.test/a", date: hoursAgo(1), title: "A" },
          { url: "https://quiet.test/b", date: hoursAgo(2), title: "B" },
          { url: "https://quiet.test/c", date: hoursAgo(3), title: "C" },
        ],
        { given: ["https://quiet.test/a", "https://quiet.test/b"] },
      )],
      [{ url: "https://quiet.test/a", headline: "書いた" }],
    );
    // 渡した2件のうち、書いたのは1件。元の題のまま出たのは、書き漏らした b と、渡していない c。
    expect(feeds).toEqual({ given: 2, written: 1 });
    expect(untitled).toBe(2);
  });

  test("one headline among the articles handed over is enough for a page: the missed ones show their original titles", () => {
    const { page, dropped } = buildFeed(
      [feed(
        [
          { url: "https://quiet.test/a", date: hoursAgo(1), title: "Original A" },
          { url: "https://quiet.test/b", date: hoursAgo(2), title: "Original B" },
          { url: "https://quiet.test/c", date: hoursAgo(3), title: "Original C" },
        ],
        { given: ["https://quiet.test/a", "https://quiet.test/b", "https://quiet.test/c"] },
      )],
      [{ url: "https://quiet.test/c", headline: "書いた1件" }],
    );
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["書いた1件", "Original A", "Original B"]);
    expect(dropped).toEqual([]);
  });

  test("when the agent was handed feed articles and wrote nothing that can be shown, there is no page: the last page is not overwritten", () => {
    const articles: CatalogItem[] = [
      { url: "https://quiet.test/a", date: hoursAgo(1), title: "A" },
      { url: "https://quiet.test/b", date: hoursAgo(100), title: "B" },
    ];
    const handed = [feed(articles, { given: ["https://quiet.test/a"] })];
    const known = remembered({ "https://quiet.test/b": "覚えていた見出し" });
    // AI は、何も書かなかった。または、読んだものに無い URL だけを書いた。
    for (const items of [[], [{ url: "https://made-up.test/x", headline: "作った URL" }]]) {
      const { page, dropped, feeds } = buildFeed(handed, items, { headlines: known });
      expect([page.sections, page.top, page.quiz]).toEqual([[], [], []]);
      // 理由は、捨てた理由の先頭にある。記録に出るのは、先の10件だけなので。
      expect(dropped[0]).toBe("AI が、渡したフィードの記事（1件）に、見出しを1件も書かなかった。この回は、紙面を作らない");
      expect(feeds).toEqual({ given: 1, written: 0 });
    }
  });

  test("a page of remembered headlines alone is fine on a day when nothing was handed over", () => {
    const quietDay = [feed([{ url: "https://quiet.test/b", date: hoursAgo(100), title: "B" }], { given: [] })];
    const { page } = buildFeed(quietDay, [], { headlines: remembered({ "https://quiet.test/b": "覚えていた見出し" }) });
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["覚えていた見出し"]);
  });

  test("the agent wrote other sites' articles but none of the feed articles it was handed: there is no page either", () => {
    const articles: CatalogItem[] = [
      { url: "https://quiet.test/a", date: hoursAgo(1), title: "Original A" },
      { url: "https://quiet.test/b", date: hoursAgo(2), title: "Original B" },
    ];
    const handed = feed(articles, { given: articles.map((a) => a.url) });
    // 開いたページ。記事が2つ。1つは古いので、載せられない。
    const opened = source("https://page.test/", "page.test", [
      { url: "https://page.test/old", date: hoursAgo(200) },
      { url: "https://page.test/p", date: hoursAgo(2) },
    ]);
    const { page, dropped, feeds, untitled } = buildFeed(
      [handed, opened],
      [
        { url: "https://page.test/old", headline: "古い記事" },
        { url: "https://page.test/p", headline: "開いたページの記事" },
      ],
    );
    // 開いたページの記事を出すと、フィードの2件が、元の題のまま、順位も無く並ぶ。この回は作らない。
    expect([page.sections, page.top, page.quiz]).toEqual([[], [], []]);
    expect([feeds, untitled]).toEqual([{ given: 2, written: 0 }, 0]);
    // ほかの捨てた理由があっても、作らなかった理由が先頭。
    expect(dropped).toHaveLength(2);
    expect(dropped[0]).toContain("渡したフィードの記事（2件）に、見出しを1件も書かなかった");
  });

  test("on a same-day rebuild too: none of today's articles handed over again came back, so there is no page", () => {
    // 今朝、見出しを書いた記事。作り直しで、もう一度渡した。AI は、開いたページの記事だけを書いた。
    const handed = feed([{ url: "https://quiet.test/a", date: hoursAgo(1), title: "Original A" }], { given: ["https://quiet.test/a"] });
    const opened = source("https://page.test/", "page.test", [{ url: "https://page.test/p", date: hoursAgo(2) }]);
    const { page } = buildFeed([handed, opened], [{ url: "https://page.test/p", headline: "開いたページの記事" }], {
      headlines: remembered({ "https://quiet.test/a": "今朝の見出し" }),
    });
    expect(page.sections).toEqual([]);
  });

  test("a site the agent did not name today keeps the name from the last build, before the feed's title", () => {
    const sources = [feed([{ url: "https://quiet.test/a", date: hoursAgo(100), title: "A" }])];
    expect(buildFeed(sources, [], { names: { "quiet.test": "前の名前" } }).page.sections[0]!.name).toBe("前の名前");
    expect(buildFeed(sources, []).page.sections[0]!.name).toBe("静かなブログ");
    const named = buildPageModel({ agent: { names: { "quiet.test": "今日の名前" }, items: [] }, sources, pinned: [FEED], historyOrder: [], previous: new Map(), names: { "quiet.test": "前の名前" }, now });
    expect(named.page.sections[0]!.name).toBe("今日の名前");
  });
});

describe("a pinned page of people's posts: the agent chooses, 号外 fills the seats left over", () => {
  const LIST = "https://social.test/list";
  const post = (n: number, h: number): CatalogItem => ({ url: `https://social.test/p/${n}`, date: hoursAgo(h) });
  /** 前に AI が見出しを書いた投稿。1と2は、もうページから流れて消えている。 */
  const KEPT = [post(1, 100), post(2, 50), post(3, 30), post(4, 28), post(5, 200)];
  const keptPosts: KeptPosts = (url) => (url === LIST ? KEPT : []);
  const headlines: KnownHeadlines = (url, key) =>
    url === LIST && KEPT.some((p) => p.url === key) ? { headline: `前の${key.split("/").at(-1)}`, who: "Aさん" } : undefined;
  const buildList = (items: AgentPage["items"], extra: Partial<PageSource> = {}, previous = new Map([[KEPT[2]!.url, 1], [KEPT[3]!.url, 1]])) =>
    buildPageModel({
      agent: { names: {}, items },
      sources: [source(LIST, "social.test", [post(8, 2), post(9, 1), post(3, 30), post(7, 90)], { pinned: true, ...extra })],
      pinned: [LIST], historyOrder: [], previous, headlines, keptPosts, now,
    });
  const today = [{ url: post(8, 2).url, headline: "今日の8" }, { url: post(9, 1).url, headline: "今日の9" }];

  test("today's posts, then one written before but never shown, then past ones, newest first, up to the seats", () => {
    const { page, dropped } = buildList(today);
    expect(page.sections[0]!.items.map((e) => [e.headline, Boolean(e.past)])).toEqual([
      ["今日の8", false], ["今日の9", false], ["前の2", false], ["前の4", true], ["前の3", true],
    ]);
    expect(page.sections[0]!.items[2]).toMatchObject({ url: KEPT[1]!.url, who: "Aさん", date: hoursAgo(50) });
    expect(dropped).toEqual([]);
    expect(page.top.map((e) => e.headline)).toEqual(["今日の8", "今日の9"]);
  });

  test("a dated post the agent wrote is not dropped for its age: it is a past one", () => {
    const { page, dropped } = buildList([...today, { url: post(7, 90).url, headline: "古い7" }], {}, new Map(KEPT.map((p) => [p.url, 4])));
    expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["今日の8", "今日の9", "前の4", "前の3", "前の2"]);
    expect(dropped).toEqual([]);
  });

  test("a page the agent picked from the history is not filled", () => {
    expect(buildList(today, { pinned: false }).page.sections[0]!.items.map((e) => e.headline)).toEqual(["今日の8", "今日の9"]);
  });

  test("when the agent wrote nothing usable, kept posts do not make a page; a kept URL that left the page does not count as written", () => {
    expect(buildList([]).page.sections).toEqual([]);
    expect(buildList([{ url: KEPT[0]!.url, headline: "ページに無い" }]).page.sections).toEqual([]);
  });
});

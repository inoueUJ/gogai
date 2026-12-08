import { describe, expect, test } from "bun:test";
import {
  FRESH_DAYS,
  MAX_FEED_ARTICLES,
  MAX_GIVEN_PER_SECTION,
  MAX_ITEMS_PER_SECTION,
  catalogOf,
  feedToHtml,
  planFeeds,
  rememberHeadlines,
  type FeedItem,
  type HeadlineMemory,
  type PlannedFeed,
  type ReadFeed,
} from "@gogai/agent-core";

/** この時計での 2026年12月7日 8:00。 */
const now = new Date(2026, 11, 7, 8, 0);
const yesterday = new Date(2026, 11, 6, 8, 0);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const OLD = FRESH_DAYS * 24 + 10; // 新しいと数えない古さ（時間）

/** 記事1つ。hours を書かなければ、日時の無い記事。 */
const item = (site: string, name: string, hours?: number): FeedItem => ({
  title: `${name} の題`,
  link: `https://${site}/${name}`,
  ...(hours === undefined ? {} : { date: hoursAgo(hours) }),
});
/** n 件の記事。新しい順。最初の記事が startHours 時間前で、1件ごとに1時間古くなる。 */
const items = (site: string, n: number, startHours = 1, prefix = "a") =>
  Array.from({ length: n }, (_, i) => item(site, `${prefix}${i + 1}`, startHours + i));
const read = (site: string, list: FeedItem[], path = "feed"): ReadFeed => ({
  url: `https://${site}/${path}`,
  finalUrl: `https://${site}/${path}`,
  feed: { title: site, items: list },
});
const names = (list: FeedItem[]) => list.map((i) => i.link.split("/").pop());
const plan = (feeds: ReadFeed[], more: { groups?: Array<{ name: string; urls: string[] }>; headlines?: HeadlineMemory; maxGiven?: number } = {}) =>
  planFeeds({ feeds, headlines: {}, now, ...more });
/** その日に、AI がこれらの記事に見出しを書いた、という記憶。 */
const headlined = (feed: ReadFeed, list: FeedItem[], when: Date, saved?: unknown): HeadlineMemory =>
  rememberHeadlines(saved, {
    sources: [{ url: feed.url, site: "x", title: "x", kind: "feed", pinned: true, items: list.map((i) => ({ url: i.link })) }],
    agent: { names: {}, items: list.map((i) => ({ url: i.link, headline: `見出し ${i.link}` })) },
    now: when,
  });

describe("planFeeds: the window (which articles can appear on the page)", () => {
  test(`a busy feed: every article of the last ${FRESH_DAYS} days, however many, and none older`, () => {
    const feed = read("busy.test", [...items("busy.test", 7), ...items("busy.test", 3, OLD, "old")]);
    expect(names(plan([feed]).feeds[0]!.window)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
  });

  test(`a quiet feed: fewer than ${MAX_ITEMS_PER_SECTION} new ones are topped up with the newest old ones`, () => {
    const feed = read("quiet.test", [...items("quiet.test", 2), ...items("quiet.test", 6, OLD, "old")]);
    expect(names(plan([feed]).feeds[0]!.window)).toEqual(["a1", "a2", "old1", "old2", "old3"]);
  });

  test(`a silent feed: with nothing new, its newest ${MAX_ITEMS_PER_SECTION} still make the window`, () => {
    const feed = read("silent.test", items("silent.test", 9, OLD, "old"));
    expect(names(plan([feed]).feeds[0]!.window)).toEqual(["old1", "old2", "old3", "old4", "old5"]);
  });

  test(`a feed without dates: the first ${MAX_ITEMS_PER_SECTION}, in the order the feed lists them`, () => {
    const feed = read("undated.test", Array.from({ length: 8 }, (_, i) => item("undated.test", `u${i + 1}`)));
    expect(names(plan([feed]).feeds[0]!.window)).toEqual(["u1", "u2", "u3", "u4", "u5"]);
  });

  test("a date in the future counts as no date: it cannot sit on top of the newest forever", () => {
    const future = { ...item("pin.test", "pinned"), date: new Date(now.getTime() + 30 * 24 * 3_600_000).toISOString() };
    const feed = read("pin.test", [future, ...items("pin.test", 6)]);
    const { window } = plan([feed]).feeds[0]!;
    expect(names(window)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "pinned"]);
    expect(window.at(-1)!.date).toBeUndefined();
    // 時計のずれ（1時間）までの先の日時は、そのまま受け取る。
    const skewed = { ...item("pin.test", "skewed"), date: new Date(now.getTime() + 30 * 60_000).toISOString() };
    expect(names(plan([read("pin.test", [skewed, ...items("pin.test", 2)])]).feeds[0]!.window)[0]).toBe("skewed");
  });

  test("the same article twice in one section is one article, counted before the window is cut", () => {
    // 2つのフィードを1つの枠に入れた。b の先頭2件は、a と同じ記事。
    const a = read("a.test", items("a.test", 3, OLD));
    const b = read("b.test", [...a.feed.items.slice(0, 2), ...items("b.test", 4, OLD + 10, "b")]);
    const { feeds } = plan([a, b], { groups: [{ name: "まとめ", urls: [a.url, b.url] }] });
    // 同じ記事は、先に貼ったフィードのものになる。窓は、合わせて席の数。
    expect(names(feeds[0]!.window)).toEqual(["a1", "a2", "a3"]);
    expect(names(feeds[1]!.window)).toEqual(["b1", "b2"]);
  });

  test("the window is cut per section, not per feed: a group of quiet feeds asks for one section's worth", () => {
    const a = read("a.test", items("a.test", 6, OLD));
    const b = read("b.test", items("b.test", 6, OLD + 100, "b"));
    const grouped = plan([a, b], { groups: [{ name: "まとめ", urls: [a.url, b.url] }] });
    expect(grouped.counts.window).toBe(MAX_ITEMS_PER_SECTION);
    // 枠に入れなければ、サイトごとの別のセクション。それぞれが席の数だけ持つ。
    expect(plan([a, b]).counts.window).toBe(MAX_ITEMS_PER_SECTION * 2);
    // 同じサイトの2つのフィードは、枠が無くても、1つのセクション。
    const same = plan([read("a.test", items("a.test", 6, OLD)), read("a.test", items("a.test", 6, OLD + 100, "b"), "other")]);
    expect(same.counts.window).toBe(MAX_ITEMS_PER_SECTION);
  });

  test("a group is told apart by the pinned URL, even when the feed was redirected to another site", () => {
    const a = read("a.test", items("a.test", 6, OLD));
    const moved: ReadFeed = { ...read("b.test", items("b.test", 6, OLD + 100, "b")), finalUrl: "https://elsewhere.test/feed" };
    expect(plan([a, moved], { groups: [{ name: "まとめ", urls: [a.url, moved.url] }] }).counts.window).toBe(MAX_ITEMS_PER_SECTION);
  });

  test("in a group, undated articles are taken from each feed in turn", () => {
    const a = read("a.test", Array.from({ length: 4 }, (_, i) => item("a.test", `a${i + 1}`)));
    const b = read("b.test", Array.from({ length: 4 }, (_, i) => item("b.test", `b${i + 1}`)));
    const { feeds } = plan([a, b], { groups: [{ name: "まとめ", urls: [a.url, b.url] }] });
    expect([names(feeds[0]!.window), names(feeds[1]!.window)]).toEqual([["a1", "a2", "a3"], ["b1", "b2"]]);
  });
});

describe("planFeeds: what is handed to the agent", () => {
  test("on the first day everything in the window is handed over", () => {
    const feed = read("quiet.test", [...items("quiet.test", 2), ...items("quiet.test", 6, OLD, "old")]);
    const { feeds, counts } = plan([feed]);
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "old1", "old2", "old3"]);
    expect(counts).toEqual({ window: 5, given: 5, remembered: 0, waiting: 0 });
  });

  test("an article headlined on an earlier day is not handed over again", () => {
    const list = items("blog.test", 4);
    const feed = read("blog.test", [item("blog.test", "new", 0.5), ...list]);
    const { feeds, counts } = plan([feed], { headlines: headlined(feed, list, yesterday) });
    expect(names(feeds[0]!.given)).toEqual(["new"]);
    expect(names(feeds[0]!.window)).toEqual(["new", "a1", "a2", "a3", "a4"]);
    expect(counts).toEqual({ window: 5, given: 1, remembered: 4, waiting: 0 });
  });

  test("the window is cut first, then the headlined ones leave: a silent feed does not dig deeper every day", () => {
    const list = items("silent.test", 12, OLD, "old");
    const feed = read("silent.test", list);
    // きのう、窓の5件に見出しを書いた。今日、6件目より後ろを AI に渡さない。
    const { feeds, counts } = plan([feed], { headlines: headlined(feed, list.slice(0, 5), yesterday) });
    expect(feeds[0]!.given).toEqual([]);
    expect(counts).toEqual({ window: 5, given: 0, remembered: 5, waiting: 0 });
  });

  test(`at most ${MAX_GIVEN_PER_SECTION} from one section at a time; the rest stay in the window and wait`, () => {
    const feed = read("busy.test", items("busy.test", 12));
    const { feeds, counts } = plan([feed]);
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    expect(feeds[0]!.window).toHaveLength(12);
    expect(counts).toEqual({ window: 12, given: MAX_GIVEN_PER_SECTION, remembered: 0, waiting: 4 });
  });

  test("the next day the waiting ones are handed over", () => {
    const list = items("busy.test", 12);
    const feed = read("busy.test", list);
    const { feeds } = plan([feed], { headlines: headlined(feed, list.slice(0, 8), yesterday) });
    expect(names(feeds[0]!.given)).toEqual(["a9", "a10", "a11", "a12"]);
  });

  test("rebuilding on the same day with nothing new hands today's articles over again", () => {
    const list = items("blog.test", 5);
    const feed = read("blog.test", list);
    // 今朝、5件の全部に見出しを書いた。作り直すと、その5件をもう一度渡す。順位とクイズを付け直してもらうため。
    const { feeds, counts } = plan([feed], { headlines: headlined(feed, list, now) });
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    expect(counts).toEqual({ window: 5, given: 5, remembered: 0, waiting: 0 });
  });

  test("on a same-day rebuild, articles that came out since the morning go first; the morning's fill the places left", () => {
    // 朝、上限の8件（a3〜a10）に見出しを書いた。そのあと、2件（a1、a2）が出た。
    const list = items("busy.test", 10);
    const feed = read("busy.test", list);
    const { feeds, counts } = plan([feed], { headlines: headlined(feed, list.slice(2), now) });
    // 新しい2件は、必ず渡る。朝の8件は、残りの6つに、新しい順。
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    // 渡し直さなかった朝の2件は、見出しを覚えている。見出しの無いまま待っている記事は、無い。
    expect(counts).toEqual({ window: 10, given: 8, remembered: 2, waiting: 0 });
  });

  test("the ones left waiting in the morning are handed over on a same-day rebuild", () => {
    const list = items("busy.test", 12);
    const feed = read("busy.test", list);
    // 朝、上限の8件（a1〜a8）に見出しを書いた。4件（a9〜a12）が、見出しの無いまま待っている。
    const second = plan([feed], { headlines: headlined(feed, list.slice(0, 8), now) });
    expect(names(second.feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a9", "a10", "a11", "a12"]);
    expect(second.counts).toEqual({ window: 12, given: 8, remembered: 4, waiting: 0 });
    // もう一度作り直す。12件の全部に見出しがある。今日の記事を、上限まで、新しい順に渡し直す。
    const third = plan([feed], { headlines: headlined(feed, list, now) });
    expect(names(third.feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    expect(third.counts).toEqual({ window: 12, given: 8, remembered: 4, waiting: 0 });
  });

  test(`when articles with no headline take all ${MAX_GIVEN_PER_SECTION} places, none of today's is handed over again`, () => {
    const list = items("busy.test", 12);
    const feed = read("busy.test", list);
    // 今朝、後ろの3件（a10〜a12）に見出しを書いた。見出しの無い記事が、9件ある。
    const { feeds, counts } = plan([feed], { headlines: headlined(feed, list.slice(9), now) });
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    // 渡さなかった4件のうち、見出しを覚えているのが3件（a10〜a12）。見出しの無いまま待つのが1件（a9）。
    expect(counts).toEqual({ window: 12, given: 8, remembered: 3, waiting: 1 });
  });

  test("in a group, articles with no headline are taken from each feed in turn, so every feed gets its newest one written", () => {
    const busy = read("busy.test", items("busy.test", 12));
    const quiet = read("quiet.test", [item("quiet.test", "q1", 40)]);
    const { feeds } = plan([busy, quiet], { groups: [{ name: "まとめ", urls: [busy.url, quiet.url] }] });
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
    expect(names(feeds[1]!.given)).toEqual(["q1"]);
  });

  test("all sections together stay under one limit, taking one from each section in turn", () => {
    const a = read("a.test", items("a.test", 8));
    const b = read("b.test", items("b.test", 8));
    const c = read("c.test", items("c.test", 2));
    const { feeds, counts } = plan([a, b, c], { maxGiven: 10 });
    expect(feeds.map((f) => f.given.length)).toEqual([4, 4, 2]);
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a3", "a4"]);
    expect(counts).toEqual({ window: 18, given: 10, remembered: 0, waiting: 8 });
  });

  test("under that limit too, articles with no headline come first: every section's, before any of today's", () => {
    // 朝、全部で8件までの上限で作った。a と b から4件ずつ渡り、2件ずつが、見出しの無いまま待っている。
    const a = read("a.test", items("a.test", 6));
    const b = read("b.test", items("b.test", 6, 1, "b"));
    const morning = headlined(b, b.feed.items.slice(0, 4), now, headlined(a, a.feed.items.slice(0, 4), now));
    const { feeds, counts } = plan([a, b], { headlines: morning, maxGiven: 8 });
    // 待っていた4件が先。残りの4つに、朝の記事を、セクションから1件ずつ順に。
    expect(names(feeds[0]!.given)).toEqual(["a1", "a2", "a5", "a6"]);
    expect(names(feeds[1]!.given)).toEqual(["b1", "b2", "b5", "b6"]);
    expect(counts).toEqual({ window: 12, given: 8, remembered: 4, waiting: 0 });
  });

  test("when that limit is used up by articles with no headline, today's are not handed over again", () => {
    const a = read("a.test", items("a.test", 5));
    const b = read("b.test", items("b.test", 3));
    // b の3件には、今朝、見出しを書いた。a の5件には、まだ無い。
    const { feeds, counts } = plan([a, b], { headlines: headlined(b, b.feed.items, now), maxGiven: 4 });
    expect(feeds.map((f) => f.given.length)).toEqual([4, 0]);
    expect(counts).toEqual({ window: 8, given: 4, remembered: 3, waiting: 1 });
  });

  test(`the limit for all sections is ${MAX_FEED_ARTICLES}`, () => {
    const many = Array.from({ length: 10 }, (_, i) => read(`s${i}.test`, items(`s${i}.test`, 10)));
    const { counts } = plan(many);
    expect(counts.given).toBe(MAX_FEED_ARTICLES);
    expect(counts.window).toBe(counts.given + counts.remembered + counts.waiting);
  });

  test("a feed with nothing to hand over keeps its window, for the page to fill its seats from", () => {
    const list = items("silent.test", 5, OLD, "old");
    const feed = read("silent.test", list);
    const planned = plan([feed], { headlines: headlined(feed, list, yesterday) }).feeds[0]!;
    expect([planned.given.length, planned.window.length]).toEqual([0, 5]);
  });
});

describe("feedToHtml and catalogOf", () => {
  const planned: PlannedFeed = {
    url: "https://blog.test/feed",
    finalUrl: "https://blog.test/feed.xml",
    title: "Blog <b>&</b> more",
    site: "https://blog.test/",
    window: [
      { title: "Given <one>", link: "https://blog.test/1?a=1&b=2", date: "2026-12-07T01:00:00.000Z", author: "A & B", summary: 'He said "hi"', image: "https://img.test/1.png" },
      { title: "Kept for the page", link: "https://blog.test/2", image: "https://img.test/avatar.png", person: true },
    ],
    given: [
      { title: "Given <one>", link: "https://blog.test/1?a=1&b=2", date: "2026-12-07T01:00:00.000Z", author: "A & B", summary: 'He said "hi"', image: "https://img.test/1.png" },
    ],
  };
  const html = feedToHtml(planned);

  test("writes only the articles handed over, one <article> each, with link, time and summary", () => {
    expect(html.match(/<article>/g)).toHaveLength(1);
    expect(html).toContain('<h2><a href="https://blog.test/1?a=1&amp;b=2">Given &lt;one&gt;</a></h2>');
    expect(html).toContain('<time datetime="2026-12-07T01:00:00.000Z">2026-12-07T01:00:00.000Z</time>');
    expect(html).toContain("<p>書いた人：A &amp; B</p>");
    expect(html).toContain("<p>He said &quot;hi&quot;</p>");
    expect(html).not.toContain("Kept for the page");
  });

  test("no tag from the feed gets through, and no picture URL is sent", () => {
    expect(html).toContain("<h1>Blog &lt;b&gt;&amp;&lt;/b&gt; more</h1>");
    expect(html).not.toContain("img.test");
  });

  test("says how many articles there are, and that it is not the whole feed", () => {
    expect(html).toContain("号外が https://blog.test/feed.xml から直接読んだ");
    expect(html).toContain("まだ見出しを書いていない記事（1件）");
    expect(html).toContain("この1件の全部に、見出しを書く");
  });

  test("the facts for the page come from the whole window, with the original title", () => {
    expect(catalogOf(planned.window)).toEqual([
      { url: "https://blog.test/1?a=1&b=2", date: "2026-12-07T01:00:00.000Z", image: "https://img.test/1.png", title: "Given <one>" },
      { url: "https://blog.test/2", image: "https://img.test/avatar.png", person: true, title: "Kept for the page" },
    ]);
  });
});

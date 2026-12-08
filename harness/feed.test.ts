import { describe, expect, test } from "bun:test";

import { FRESH_DAYS, catalogOf, feedToHtml, planFeeds } from "@gogai/agent-core";
import {
  FEED_MAX_BYTES,
  MAX_FEED_ITEMS,
  MAX_SUMMARY_CHARS,
  fetchFeed,
  parseFeed,
  sortFeedReads,
  type Feed,
} from "../apps/extension/lib/feed";
import { ATOM, HTML_PAGE, RSS_10, RSS_20, manyItemsFeed } from "./fixtures/feeds";

/** 確かめ用のフィードの記事が、みな新しい時刻。 */
const NOW = new Date("2026-11-19T12:00:00Z");
/**
 * 読んだフィードを、号外が AI に渡す形にする（agent-core の feed-plan.ts）。見出しは、まだ1つも覚えていない。
 * 読む所（lib/feed.ts）と、絞って HTML にする所（feed-plan.ts）が、つながって動くことを確かめる。
 */
const handedOver = (feed: Feed, url: string, at = NOW) =>
  planFeeds({ feeds: [{ url, finalUrl: url, feed }], headlines: {}, now: at }).feeds[0]!;

describe("parseFeed: RSS 2.0", () => {
  const feed = parseFeed(RSS_20, "https://blog.test/feed.xml")!;

  test("reads the feed's name and site", () => {
    expect(feed.title).toBe("確かめ用のブログ");
    expect(feed.site).toBe("https://blog.test/");
  });

  test("keeps items it can link to, newest first, and puts the undated one last", () => {
    expect(feed.items.map((item) => item.link)).toEqual([
      "https://blog.test/posts/guid", // リンクが無く、guid が URL
      "https://blog.test/posts/map",
      "https://blog.test/posts/relative", // 相対リンクを、フィードの場所で絶対にした
      "https://blog.test/posts/undated",
    ]);
  });

  test("turns every date into UTC ISO, whatever zone the feed wrote", () => {
    expect(feed.items.map((item) => item.date)).toEqual([
      "2026-11-19T01:00:00.000Z",
      "2026-11-18T00:00:00.000Z", // +0900 の 9時は、世界標準時の0時
      "2026-11-17T12:00:00.000Z",
      undefined,
    ]);
  });

  test("decodes a title without mistaking Map<string, number> for a tag", () => {
    expect(feed.items[1]!.title).toBe("Map<string, number> の使い方 & その先");
  });

  test("turns the HTML of a summary into plain text, dropping scripts and styles", () => {
    expect(feed.items[1]!.summary).toBe("本文の始め。");
    expect(feed.items[0]!.summary).toBe("エスケープされた & HTML");
    expect(feed.items[1]!.author).toBe("山田");
  });
});

describe("parseFeed: Atom and RSS 1.0", () => {
  test("Atom: the article's own link, the published time, and the author (with the feed's as fallback)", () => {
    const feed = parseFeed(ATOM, "https://atom.test/feed.atom")!;
    expect(feed.title).toBe("確かめ用の Atom");
    expect(feed.site).toBe("https://atom.test/"); // rel="self" ではない方
    expect(feed.items).toEqual([
      {
        title: "xhtml の記事",
        link: "https://atom.test/entries/2",
        date: "2026-11-18T09:30:00.000Z",
        author: "フィードの著者",
        summary: "xhtml の中身",
      },
      {
        title: "太字の題",
        link: "https://atom.test/entries/1", // .atom（rel="self"）ではない
        date: "2026-11-17T23:00:00.000Z", // updated ではなく published
        author: "記事の著者",
        summary: "要約の本文",
      },
    ]);
  });

  test("RSS 1.0: items next to the channel, and rdf:about when there is no link", () => {
    const feed = parseFeed(RSS_10, "https://rdf.test/index.rdf")!;
    expect(feed.title).toBe("確かめ用の RSS 1.0");
    expect(feed.items.map((item) => [item.link, item.date, item.author])).toEqual([
      ["https://rdf.test/a", "2026-11-17T22:00:00.000Z", "佐藤"],
      ["https://rdf.test/b", "2026-11-17T21:00:00.000Z", undefined],
    ]);
  });
});

describe("parseFeed: what is not a feed, and the limits", () => {
  test("an HTML page, an empty string and plain words are not feeds", () => {
    expect(parseFeed(HTML_PAGE, "https://page.test/")).toBeNull();
    expect(parseFeed("", "https://page.test/")).toBeNull();
    expect(parseFeed("just words", "https://page.test/")).toBeNull();
  });

  test(`keeps at most ${MAX_FEED_ITEMS} items, the newest`, () => {
    const feed = parseFeed(manyItemsFeed(40), "https://many.test/feed")!;
    expect(feed.items).toHaveLength(MAX_FEED_ITEMS);
    expect(feed.items[0]!.title).toBe("記事 0");
    expect(feed.items.at(-1)!.title).toBe(`記事 ${MAX_FEED_ITEMS - 1}`);
  });

  test(`cuts a summary at ${MAX_SUMMARY_CHARS} characters`, () => {
    const summary = parseFeed(manyItemsFeed(1, 1000), "https://many.test/feed")!.items[0]!.summary!;
    expect([...summary]).toHaveLength(MAX_SUMMARY_CHARS + 1);
    expect(summary.endsWith("…")).toBe(true);
  });
});

describe("a parsed feed, as the agent reads it", () => {
  test("one <article> per item, with the title link and the time", () => {
    const html = feedToHtml(handedOver(parseFeed(RSS_20, "https://blog.test/feed.xml")!, "https://blog.test/feed.xml"));
    expect(html.match(/<article>/g)).toHaveLength(4);
    expect(html).toContain('<h2><a href="https://blog.test/posts/map">Map&lt;string, number&gt; の使い方 &amp; その先</a></h2>');
    expect(html).toContain('<time datetime="2026-11-18T00:00:00.000Z">');
    expect(html).toContain("号外が https://blog.test/feed.xml から直接読んだ");
  });

  test("lets no tag from the feed through, in text or in a link", () => {
    const html = feedToHtml(
      handedOver(
        {
          title: '<script>alert("t")</script>',
          items: [{ title: "<img src=x onerror=alert(1)>", link: 'https://a.test/?q="x"&y=<z>', summary: "<b>s</b>" }],
        },
        "https://a.test/feed",
      ),
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain('href="https://a.test/?q=&quot;x&quot;&amp;y=&lt;z&gt;"');
  });
});

describe("fetchFeed", () => {
  /** にせの fetch。返事を1つ決めて返す。転送のあとの場所（url）も決められる。 */
  const answer =
    (body: BodyInit | null, init: ResponseInit = {}, finalUrl?: string) =>
    async (_url: string, sent?: RequestInit) => {
      lastInit = sent;
      const res = new Response(body, init);
      if (finalUrl) Object.defineProperty(res, "url", { value: finalUrl });
      return res;
    };
  let lastInit: RequestInit | undefined;

  test("a feed: read directly, without cookies, from wherever it was redirected to", async () => {
    const result = await fetchFeed(
      "https://blog.test/feed",
      answer(RSS_20, { headers: { "content-type": "application/rss+xml" } }, "https://blog.test/feed.xml"),
    );
    expect(result.kind).toBe("feed");
    if (result.kind !== "feed") return;
    expect(result.finalUrl).toBe("https://blog.test/feed.xml");
    expect(result.feed.items).toHaveLength(4);
    expect(lastInit?.credentials).toBe("omit");
  });

  test(`reading a feed throws nothing away: an article older than ${FRESH_DAYS} days stays, to fill a quiet section`, async () => {
    // 11/21 6時（世界標準時）。11/19 1時の記事は53時間前で新しく、11/18 0時と 11/17 12時の記事は3日より古い。
    const url = "https://blog.test/feed.xml";
    const result = await fetchFeed(url, answer(RSS_20, { headers: { "content-type": "application/rss+xml" } }));
    if (result.kind !== "feed") throw new Error(result.kind);
    expect(result.feed.items).toHaveLength(4);
    // 新しい記事が1件だけなので、古い記事も窓に入り、初めての日は AI に渡る。
    const planned = handedOver(result.feed, url, new Date("2026-11-21T06:00:00Z"));
    expect(planned.window.map((item) => item.link)).toContain("https://blog.test/posts/map");
    expect(feedToHtml(planned).match(/<article>/g)).toHaveLength(4);
  });

  test("a feed served as text/html is still read: what decides is the content, not the label", async () => {
    const result = await fetchFeed("https://atom.test/", answer(ATOM, { headers: { "content-type": "text/html" } }));
    expect(result.kind).toBe("feed");
  });

  test("an ordinary page is left to the browser, which opens it logged in", async () => {
    expect(await fetchFeed("https://x.test/i/lists/1", answer(HTML_PAGE, { headers: { "content-type": "text/html" } }))).toEqual({
      kind: "page",
    });
    // 届かなかったときも、ブラウザに任せる。ログインしたブラウザなら開けるかもしれない。
    expect(await fetchFeed("https://x.test/", async () => Promise.reject(new TypeError("network")))).toEqual({ kind: "page" });
    expect(await fetchFeed("https://x.test/", answer("forbidden", { status: 403, headers: { "content-type": "text/html" } }))).toEqual({
      kind: "page",
    });
  });

  test("something that calls itself a feed but cannot be read fails, and is not opened in the browser", async () => {
    const broken = await fetchFeed("https://b.test/feed", answer("<html>oops</html>", { headers: { "content-type": "application/atom+xml" } }));
    expect(broken).toEqual({ kind: "failed", reason: "feed: not a readable RSS or Atom document" });
    const gone = await fetchFeed("https://b.test/feed", answer("", { status: 404, headers: { "content-type": "application/rss+xml" } }));
    expect(gone).toEqual({ kind: "failed", reason: "feed: HTTP 404" });
  });

  test("reads the charset the feed names, such as Shift_JIS", async () => {
    const ascii = (s: string) => new TextEncoder().encode(s);
    const kiji = new Uint8Array([139, 76, 142, 150]); // 「記事」の Shift_JIS
    const parts = [
      ascii('<?xml version="1.0" encoding="Shift_JIS"?><rss version="2.0"><channel><title>'),
      kiji,
      ascii("</title><item><title>x</title><link>https://sjis.test/1</link></item></channel></rss>"),
    ];
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    const result = await fetchFeed("https://sjis.test/feed", answer(bytes, { headers: { "content-type": "application/xml" } }));
    expect(result.kind === "feed" && result.feed.title).toBe("記事");
  });

  test(`stops reading at ${FEED_MAX_BYTES / 1024 / 1024} MB, and still reads the items before that`, async () => {
    const huge = manyItemsFeed(20, 150_000); // 1つ約 450KB（あ は UTF-8 で3バイト）、全部で約 9MB
    expect(new TextEncoder().encode(huge).length).toBeGreaterThan(FEED_MAX_BYTES);
    const result = await fetchFeed("https://many.test/feed", answer(huge, { headers: { "content-type": "application/rss+xml" } }));
    expect(result.kind).toBe("feed");
    if (result.kind !== "feed") return;
    expect(result.feed.items.length).toBeGreaterThan(0);
    expect(result.feed.items.length).toBeLessThan(20);
  });
});

describe("sortFeedReads", () => {
  test("feeds are passed on as read; what was not a feed goes to the browser; failures are reported", () => {
    const feed: Feed = { title: "busy", items: [{ title: "busy0", link: "https://busy.test/0" }] };
    const { feeds, failed, rest } = sortFeedReads([
      { url: "https://busy.test/feed", result: { kind: "feed", finalUrl: "https://busy.test/feed.xml", feed } },
      { url: "https://x.test/i/lists/1", result: { kind: "page" } },
      { url: "https://gone.test/feed", result: { kind: "failed", reason: "feed: HTTP 404" } },
    ]);
    expect(feeds).toEqual([{ url: "https://busy.test/feed", finalUrl: "https://busy.test/feed.xml", feed }]);
    expect(rest).toEqual(["https://x.test/i/lists/1"]);
    expect(failed).toEqual([{ url: "https://gone.test/feed", reason: "feed: HTTP 404" }]);
  });
});

describe("the pictures a feed carries", () => {
  // 絵の置き場所は、フィードによって違う。中身は作りもの。
  const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>t</title>
<item><title>a</title><link>https://a.test/1</link><enclosure url="https://img.test/1.png" type="image/png" length="1"/></item>
<item><title>b</title><link>https://a.test/2</link><media:content url="https://img.test/2.jpg" medium="image"/></item>
<item><title>c</title><link>https://a.test/3</link><enclosure url="http://img.test/3.png" type="image/png"/></item>
<item><title>d</title><link>https://a.test/4</link><enclosure url="https://a.test/4.mp3" type="audio/mpeg"/></item>
<item><title>e</title><link>https://a.test/5</link><enclosure url="https://img.test/up/5.png?v=1" length="0" type="false"/></item>
<item><title>f</title><link>https://a.test/6</link><enclosure url="https://a.test/6" type="false"/></item>
</channel></rss>`;
  const ATOM_FEED = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>r</title>
<entry><title>v1</title><link rel="alternate" href="https://code.test/r/1"/><media:thumbnail url="https://avatars.code.test/u/1"/></entry>
<entry><title>v2</title><link href="https://video.test/w/2"/><media:group><media:thumbnail url="https://video.test/thumb/2.jpg"/></media:group></entry>
</feed>`;

  test("RSS: an image enclosure or image media:content, https only, and nothing for audio", () => {
    expect(parseFeed(RSS, "https://a.test/feed")!.items.map((item) => item.image)).toEqual([
      "https://img.test/1.png",
      "https://img.test/2.jpg",
      undefined,
      undefined,
      // type が種類の形をしていない（type="false"）ときは、URL の終わりで決める。
      "https://img.test/up/5.png?v=1",
      undefined,
    ]);
  });

  test("Atom: media:thumbnail, also inside media:group; an avatar is marked as a person", () => {
    const feed = parseFeed(ATOM_FEED, "https://code.test/r.atom")!;
    // 紙面の事実には、元の題も入る。AI が見出しを書かなかった記事を、この題で出す。
    expect(catalogOf(feed.items)).toEqual([
      { url: "https://code.test/r/1", image: "https://avatars.code.test/u/1", person: true, title: "v1" },
      { url: "https://video.test/w/2", image: "https://video.test/thumb/2.jpg", title: "v2" },
    ]);
  });

  test("the pictures are facts for the page, never part of what the agent reads", () => {
    const html = feedToHtml(handedOver(parseFeed(RSS, "https://a.test/feed")!, "https://a.test/feed"));
    expect(html).toContain("https://a.test/1");
    expect(html).not.toContain("img.test");
  });
});

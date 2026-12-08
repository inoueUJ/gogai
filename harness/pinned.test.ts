import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BLOCKED_SITES,
  BLOCKED_REASON,
  HOMEPAGE_SYSTEM_PROMPT,
  KICKOFF_LABELS,
  OUTPUT_PATH,
  MAX_PINNED_URLS,
  addPinnedUrls,
  buildKickoffMessage,
  canonicalUrl,
  moveItem,
  parsePinnedUrls,
} from "@gogai/agent-core";

describe("parsePinnedUrls", () => {
  test("reads one URL per line, skipping blanks and comments", () => {
    const { urls, rejected } = parsePinnedUrls(
      ["  https://x.com/i/lists/123  ", "", "# あとで足す", "https://github.com/notifications"],
      [],
    );
    expect(urls).toEqual(["https://x.com/i/lists/123", "https://github.com/notifications"]);
    expect(rejected).toEqual([]);
  });

  test("adds https:// to a line written without it", () => {
    expect(parsePinnedUrls(["x.com/i/lists/123"], []).urls).toEqual(["https://x.com/i/lists/123"]);
  });

  test("the same page written twice is read once", () => {
    const { urls, rejected } = parsePinnedUrls(
      ["https://x.com/i/lists/123", "https://x.com/i/lists/123/", "https://x.com/i/lists/123#top"],
      [],
    );
    expect(urls).toEqual(["https://x.com/i/lists/123"]);
    expect(rejected).toEqual([]);
  });

  test("a line that is not an http(s) URL is rejected, with the reason", () => {
    const { urls, rejected } = parsePinnedUrls(["not a url", "file:///etc/passwd", "javascript:alert(1)"], []);
    expect(urls).toEqual([]);
    expect(rejected.map((r) => r.reason)).toEqual(["URL の形ではない", "URL の形ではない", "URL の形ではない"]);
  });

  test("the blocked list wins over a pinned page", () => {
    const { urls, rejected } = parsePinnedUrls(
      ["https://mail.google.com/mail/u/0/", "https://x.com/i/lists/123"],
      DEFAULT_BLOCKED_SITES,
    );
    expect(urls).toEqual(["https://x.com/i/lists/123"]);
    expect(rejected).toEqual([{ line: "https://mail.google.com/mail/u/0/", reason: "「読まないサイト」に入っている" }]);
  });

  test("local addresses are never pinned, even with an empty blocked list", () => {
    const { urls, rejected } = parsePinnedUrls(["http://localhost:3000/", "http://192.168.1.1/"], []);
    expect(urls).toEqual([]);
    expect(rejected.map((r) => r.reason)).toEqual([
      "localhost や家の中のネットワークは読まない",
      "localhost や家の中のネットワークは読まない",
    ]);
  });

  test("lines past the limit are rejected, not silently dropped", () => {
    const lines = Array.from({ length: MAX_PINNED_URLS + 2 }, (_, i) => `https://example.org/page/${i}`);
    const { urls, rejected } = parsePinnedUrls(lines, []);
    expect(urls).toHaveLength(MAX_PINNED_URLS);
    expect(rejected).toHaveLength(2);
    expect(rejected[0]!.reason).toBe(`${MAX_PINNED_URLS}個を超えた`);
  });
});

describe("canonicalUrl", () => {
  test("ignores a trailing slash and a fragment, keeps the query", () => {
    expect(canonicalUrl("https://x.com/i/lists/1/#a")).toBe("https://x.com/i/lists/1");
    expect(canonicalUrl("https://x.com/search?q=a")).not.toBe(canonicalUrl("https://x.com/search?q=b"));
  });
});

describe("addPinnedUrls", () => {
  const current = ["https://a.test/feed", "https://b.test/list"];

  test("adds the pasted lines after the ones already there, in the order pasted", () => {
    const { urls, rejected } = addPinnedUrls(current, ["c.test/feed", "", "https://d.test/"], []);
    expect(urls).toEqual([...current, "https://c.test/feed", "https://d.test/"]);
    expect(rejected).toEqual([]);
  });

  test("a page already in the list is not added twice, and the reason is given", () => {
    const { urls, rejected } = addPinnedUrls(current, ["https://a.test/feed/", "https://c.test/"], []);
    expect(urls).toEqual([...current, "https://c.test/"]);
    expect(rejected).toEqual([{ line: "https://a.test/feed/", reason: "もう入っている" }]);
  });

  test("a line that cannot be read is given back with the reason, and the rest is added", () => {
    const { urls, rejected } = addPinnedUrls(current, ["not a url", "https://c.test/"], []);
    expect(urls).toEqual([...current, "https://c.test/"]);
    expect(rejected).toEqual([{ line: "not a url", reason: "URL の形ではない" }]);
  });

  test("stops at the limit, counting the ones already there", () => {
    const full = Array.from({ length: MAX_PINNED_URLS - 1 }, (_, i) => `https://example.org/page/${i}`);
    const { urls, rejected } = addPinnedUrls(full, ["https://c.test/", "https://d.test/"], []);
    expect(urls).toEqual([...full, "https://c.test/"]);
    expect(rejected).toEqual([{ line: "https://d.test/", reason: `${MAX_PINNED_URLS}個を超えた` }]);
  });

  test("keeps a page that was blocked after it was pinned: the build decides, not the list", () => {
    const { urls, rejected } = addPinnedUrls(["https://mail.google.com/mail/"], ["https://c.test/"], DEFAULT_BLOCKED_SITES);
    expect(urls).toEqual(["https://mail.google.com/mail/", "https://c.test/"]);
    expect(rejected).toEqual([]);
  });

  test("does not change the list it was given", () => {
    addPinnedUrls(current, ["https://c.test/"], []);
    expect(current).toEqual(["https://a.test/feed", "https://b.test/list"]);
  });
});

describe("moveItem", () => {
  const list = ["a", "b", "c", "d"];

  test("moves one item up or down, keeping the others in order", () => {
    expect(moveItem(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(list, 1, 2)).toEqual(["a", "c", "b", "d"]);
  });

  test("moves nothing when a position is outside the list, or the same", () => {
    expect(moveItem(list, 1, 1)).toEqual(list);
    expect(moveItem(list, -1, 2)).toEqual(list);
    expect(moveItem(list, 1, 4)).toEqual(list);
    expect(moveItem(list, 0.5, 2)).toEqual(list);
  });

  test("does not change the list it was given", () => {
    moveItem(list, 3, 0);
    expect(list).toEqual(["a", "b", "c", "d"]);
  });
});

describe("buildKickoffMessage", () => {
  const now = new Date("2026-11-16T21:02:11.000Z");

  test("lists the pinned pages, one per line", () => {
    const message = buildKickoffMessage({ now, pinnedUrls: ["https://x.com/i/lists/123", "https://github.com/notifications"] });
    expect(message).toContain(KICKOFF_LABELS.pinned);
    expect(message).toContain("- https://x.com/i/lists/123\n- https://github.com/notifications");
  });

  test("says nothing about pinned pages when there are none", () => {
    expect(buildKickoffMessage({ now })).not.toContain(KICKOFF_LABELS.pinned);
    expect(buildKickoffMessage({ now, pinnedUrls: [] })).not.toContain(KICKOFF_LABELS.pinned);
  });

  test("lists the feeds already placed in the workspace apart from the pages to open", () => {
    const message = buildKickoffMessage({
      now,
      pinnedUrls: ["https://x.com/i/lists/123"],
      feeds: [{ mountPath: "/mnt/session/uploads/feeds/a_0.html", title: "ブログ", bytes: 1200 }],
    });
    expect(message).toContain(`${KICKOFF_LABELS.feeds}`);
    expect(message).toContain("- /mnt/session/uploads/feeds/a_0.html（ブログ、1200字）");
    expect(message.indexOf("- https://x.com/i/lists/123")).toBeLessThan(message.indexOf(KICKOFF_LABELS.feeds));
    expect(buildKickoffMessage({ now, feeds: [] })).not.toContain(KICKOFF_LABELS.feeds);
  });

  test("says how many articles each feed file holds, and how many there are in all, so the agent can count what it wrote", () => {
    const message = buildKickoffMessage({
      now,
      feeds: [
        { mountPath: "/mnt/session/uploads/feeds/a_0.html", title: "ブログ", bytes: 1200, articles: 3 },
        { mountPath: "/mnt/session/uploads/feeds/b_1.html", title: "ニュース", bytes: 800, articles: 1 },
      ],
    });
    expect(message).toContain("- /mnt/session/uploads/feeds/a_0.html（ブログ、記事3件、1200字）");
    expect(message).toContain("- /mnt/session/uploads/feeds/b_1.html（ニュース、記事1件、800字）");
    expect(message).toContain("フィードの記事は、全部で4件。この4件の全部に、見出しを書く。");
  });
});

describe("the prompt and the tools agree", () => {
  test("the prompt names what the kickoff message and the cleaner hand it", () => {
    // 頼み方の見出し（必ず読むページ）と、掃除が残す形（article、time datetime）を、指示文が指している。
    // 言い回しではなく、同じ言葉を使っているかを見る。見出しは KICKOFF_LABELS の1か所で決まる。
    for (const phrase of [KICKOFF_LABELS.pinned, KICKOFF_LABELS.feeds, BLOCKED_REASON, OUTPUT_PATH, "<article>", "<time datetime="]) {
      expect(HOMEPAGE_SYSTEM_PROMPT).toContain(phrase);
    }
  });

  test("the prompt does not let the agent choose among a feed's articles: 号外 decides which ones show", () => {
    // フィードの記事を AI に選ばせると、5件より多いフィードから、1〜3件しか返ってこなかった。
    // だから指示文は「選ばない。全部に見出しを書く」と言う。「1つのフィードから何件まで」を、もう一度書かない。
    expect(HOMEPAGE_SYSTEM_PROMPT).toContain("フィードの記事は、選ばない");
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toMatch(/1つのフィードから/);
  });

  test("the prompt has no rule of its own about how new an article must be: that is the page model's", () => {
    // 新しさの決まりは page-model.ts の1か所だけ。指示文にも書くと、号外の数字を変えても、AI が先に捨てる。
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toMatch(/\d+\s*時間/);
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toMatch(/\d+\s*日(より|以内|まで)/);
  });
});

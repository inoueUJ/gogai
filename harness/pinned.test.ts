import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BLOCKED_SITES,
  BLOCKED_REASON,
  HOMEPAGE_SYSTEM_PROMPT,
  KICKOFF_LABELS,
  OUTPUT_PATH,
  MAX_PINNED_URLS,
  buildKickoffMessage,
  canonicalUrl,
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

  test("keeps the user's standing instructions after the pinned pages", () => {
    const message = buildKickoffMessage({ now, pinnedUrls: ["https://x.com/i/lists/123"], userSystemPrompt: "技術の話を中心に" });
    expect(message.indexOf(KICKOFF_LABELS.pinned)).toBeLessThan(message.indexOf(KICKOFF_LABELS.standing));
    expect(message).toContain("技術の話を中心に");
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

  test("the prompt has no rule of its own about how new an article must be: that is the page model's", () => {
    // 新しさの決まりは page-model.ts の1か所だけ。指示文にも書くと、号外の数字を変えても、AI が先に捨てる。
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toMatch(/\d+\s*時間/);
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toMatch(/\d+\s*日(より|以内|まで)/);
  });
});

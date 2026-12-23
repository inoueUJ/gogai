import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PageModel } from "@gogai/agent-core";
import { Paper, entryDate } from "../apps/extension/entrypoints/newtab/components/Paper";

/** 保存されていた紙面。中身は作りもの。危ない形の URL も混ぜてある。 */
const PAGE: PageModel = {
  version: 2,
  builtAt: "2026-11-23T00:00:00.000Z",
  top: [
    { url: "https://feed.test/z1", headline: "フィードの記事", image: "https://feed.test/z1.png", site: "feed.test", siteName: "フィード", fresh: true },
    { url: "https://social.test/p/1", headline: "投稿1", who: "Aさん", image: "https://pics.test/a.jpg", person: true, site: "social.test", siteName: "ソーシャル", fresh: true },
  ],
  sections: [
    {
      site: "feed.test",
      name: "フィード",
      items: [
        { url: "https://feed.test/z1", headline: "フィードの記事", image: "https://feed.test/z1.png", site: "feed.test", siteName: "フィード", fresh: true },
        { url: "javascript:alert(1)", headline: "<b>押せない記事</b>", image: "http://feed.test/x.png", site: "feed.test", siteName: "フィード", fresh: false },
      ],
    },
    {
      site: "social.test",
      name: "ソーシャル",
      items: [{ url: "https://social.test/p/1", headline: "投稿1", who: "Aさん", image: "https://pics.test/a.jpg", person: true, site: "social.test", siteName: "ソーシャル", fresh: true }],
    },
  ],
  quiz: [{ url: "https://feed.test/z1", site: "feed.test", siteName: "フィード", question: "問い", answer: "ひみつの答え" }],
};

const html = renderToStaticMarkup(createElement(Paper, { page: PAGE, iconFor: (url: string) => `icon:${url}` }));

describe("Paper", () => {
  test("top, then one section per site with its icon, then the quiz", () => {
    expect(html.indexOf("今日の2本")).toBeLessThan(html.indexOf("<h3>"));
    expect(html.indexOf("<h3>")).toBeLessThan(html.indexOf("クイズ"));
    expect(html).toContain('<h3><img class="source-icon" src="icon:https://feed.test/" alt=""/>フィード</h3>');
  });

  test("the top shows where each item came from, and who said it", () => {
    expect(html).toContain("ソーシャル ・ Aさん");
  });

  test("a person's icon is round; an http picture falls back to the site icon", () => {
    expect(html).toContain('class="thumb person" src="https://pics.test/a.jpg"');
    expect(html).not.toContain("http://feed.test/x.png");
    expect(html).toContain('class="thumb icon" src="icon:javascript:alert(1)"');
  });

  test("only http(s) URLs become links, and text is text", () => {
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("&lt;b&gt;押せない記事&lt;/b&gt;");
  });

  test("pictures load without telling the site where they were shown", () => {
    expect(html.toLowerCase()).toContain('referrerpolicy="no-referrer"');
  });

  test("the answer stays hidden until asked for", () => {
    expect(html).toContain("答えを見る");
    expect(html).not.toContain("ひみつの答え");
  });
});

describe("Paper with a group", () => {
  /** 枠のセクション。2つのサイトの記事が、1つのセクションに混ざっている。 */
  const grouped: PageModel = {
    ...PAGE,
    top: [],
    quiz: [],
    sections: [
      {
        site: "group:0",
        name: "まとめ",
        sites: ["feed.test", "social.test"],
        items: [
          { url: "https://feed.test/z1", headline: "フィードの記事", site: "feed.test", siteName: "フィード", fresh: true },
          { url: "https://social.test/p/1", headline: "投稿1", who: "Aさん", site: "social.test", siteName: "ソーシャル", fresh: true },
        ],
      },
      PAGE.sections[1]!,
    ],
  };
  const groupHtml = renderToStaticMarkup(createElement(Paper, { page: grouped, iconFor: (url: string) => `icon:${url}` }));

  test("the heading of a group shows the icons of its sites, then its name", () => {
    expect(groupHtml).toContain(
      '<h3><span class="source-icons"><img class="source-icon" src="icon:https://feed.test/" alt=""/><img class="source-icon" src="icon:https://social.test/" alt=""/></span>まとめ</h3>',
    );
  });

  test("inside a group each article says which site it came from; in a site's own section it does not", () => {
    const [, group, own] = groupHtml.split("</section>");
    expect(group).toContain('<div class="entry-meta"><span>フィード</span></div>');
    expect(group).toContain('<div class="entry-meta"><span>ソーシャル ・ Aさん</span></div>');
    expect(own).toContain('<div class="entry-meta"><span>Aさん</span></div>');
  });
});

describe("Paper with articles that fill the empty seats", () => {
  /** その日の昼（見る人の時計で）。どの時差で動かしても、同じ日付になる。 */
  const noon = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).toISOString();
  const NEW = noon(2026, 11, 22);
  const OLD = noon(2026, 11, 10);
  const LAST_YEAR = noon(2025, 12, 4);
  const filled: PageModel = {
    ...PAGE,
    builtAt: noon(2026, 11, 23),
    top: [],
    quiz: [],
    sections: [
      {
        site: "feed.test",
        name: "フィード",
        items: [
          { url: "https://feed.test/new", headline: "新しい記事", site: "feed.test", siteName: "フィード", fresh: true, date: NEW },
          { url: "https://feed.test/old", headline: "古い記事", site: "feed.test", siteName: "フィード", fresh: false, past: true, date: OLD },
          { url: "https://feed.test/last-year", headline: "去年の記事", site: "feed.test", siteName: "フィード", fresh: false, past: true, date: LAST_YEAR },
          { url: "https://feed.test/undated", headline: "日付の無い、前に載せた記事", site: "feed.test", siteName: "フィード", fresh: false, past: true },
        ],
      },
      {
        site: "group:0",
        name: "まとめ",
        sites: ["social.test"],
        items: [{ url: "https://social.test/p/9", headline: "前に載せた投稿", who: "Aさん", site: "social.test", siteName: "ソーシャル", fresh: false, past: true, date: OLD }],
      },
    ],
  };
  // 属性の名前の大文字と小文字は、描く道具が決める。小文字にそろえて比べる。
  const filledHtml = renderToStaticMarkup(createElement(Paper, { page: filled, iconFor: (url: string) => `icon:${url}` })).toLowerCase();
  const [top, own, group] = filledHtml.split("</section>");
  const time = (iso: string, text: string) => `<time datetime="${iso.toLowerCase()}">${text}</time>`;

  test("nothing is folded away: every article of the section is on the page", () => {
    expect(own!.match(/<li class="entry/g)).toHaveLength(4);
    expect(filledHtml).not.toContain("<details");
  });

  test("a past article is marked, so it can be shown dimmed; a new one is not, and both show their dates", () => {
    expect(own!.match(/<li class="entry past">/g)).toHaveLength(3);
    expect(own!.match(/<li class="entry">/g)).toHaveLength(1);
    expect(own).toContain(`<div class="entry-meta">${time(OLD, "11月10日")}</div>`);
    expect(own).toContain(`<div class="entry-meta">${time(NEW, "11月22日")}</div>`);
  });

  test("a date from another year shows the year; a past article without a date shows no date", () => {
    expect(own).toContain(time(LAST_YEAR, "2025年12月4日"));
    expect(own!.match(/<time /g)).toHaveLength(3);
  });

  test("when no article can be picked for the top, its row stays on the page and says so", () => {
    expect(top).toContain('<h2 id="paper-top">今日の3本</h2>');
    expect(top).toContain("今日は、選べる新しい記事がありませんでした。");
    expect(html).not.toContain("今日は、選べる新しい記事がありませんでした。");
  });

  test("the date comes after the site and the person", () => {
    expect(group).toContain(`<div class="entry-meta"><span>ソーシャル ・ aさん</span>${time(OLD, "11月10日")}</div>`);
  });

  test("a date that cannot be read is shown as nothing", () => {
    expect(entryDate("not a date", filled.builtAt)).toBe("");
    expect(entryDate(OLD, filled.builtAt)).toBe("11月10日");
  });
});

import { describe, expect, test } from "bun:test";
import { MAX_PAGE_ITEMS, itemsFromHtml } from "../apps/extension/lib/page-items";

/** 掃除したあとの形（リンクは絶対の URL）。中身は作りもの。 */
const TIMELINE = `
<article><img src="https://pics.test/profile_images/a.jpg" />
  <a href="https://social.test/a">Aさん</a>
  <a href="https://social.test/a/status/1"><time datetime="2026-11-22T20:00:00Z">3h</time></a>
  <p>出した。<a href="https://blog.test/post">記事</a></p></article>
<ul>
  <li><a href="https://news.test/1"><img src="https://news.test/1.jpg" />見出し1</a></li>
  <li><img src="https://news.test/2.jpg" /><a href="https://news.test/2">見出し2</a></li>
  <li><a href="https://news.test/3">見出し3</a> <img src="http://news.test/3.jpg" /></li>
</ul>
<a href="https://news.test/2">見出し2（もう一度）</a>
<article><img src="https://news.test/4-thumb.jpg" /><h2><a href="https://news.test/4">ニュースサイトの記事の一覧も article</a></h2></article>
<a href="javascript:alert(1)">x</a><a href="/relative">y</a>`;

describe("itemsFromHtml", () => {
  const items = itemsFromHtml(TIMELINE);
  const byUrl = (url: string) => items.find((item) => item.url === url);

  test("keeps http(s) links only, one item per URL", () => {
    expect(items.map((item) => item.url)).toEqual([
      "https://social.test/a",
      "https://social.test/a/status/1",
      "https://blog.test/post",
      "https://news.test/1",
      "https://news.test/2",
      "https://news.test/3",
      "https://news.test/4",
    ]);
  });

  test("a post: its time and the picture in it (the person's icon) belong to its links", () => {
    expect(byUrl("https://social.test/a/status/1")).toEqual({
      url: "https://social.test/a/status/1",
      date: "2026-11-22T20:00:00.000Z",
      image: "https://pics.test/profile_images/a.jpg",
      person: true,
    });
  });

  test("a list: the picture inside the link, or in the same row; never an http one", () => {
    expect(byUrl("https://news.test/1")).toEqual({ url: "https://news.test/1", image: "https://news.test/1.jpg" });
    expect(byUrl("https://news.test/2")).toEqual({ url: "https://news.test/2", image: "https://news.test/2.jpg" });
    expect(byUrl("https://news.test/3")).toEqual({ url: "https://news.test/3" });
  });

  test("an article tile's picture is a picture, not a face: only an avatar-like URL is round", () => {
    expect(byUrl("https://news.test/4")).toEqual({ url: "https://news.test/4", image: "https://news.test/4-thumb.jpg" });
  });

  test(`keeps at most ${MAX_PAGE_ITEMS} items`, () => {
    const many = Array.from({ length: MAX_PAGE_ITEMS + 5 }, (_, i) => `<a href="https://m.test/${i}">${i}</a>`).join("");
    expect(itemsFromHtml(many)).toHaveLength(MAX_PAGE_ITEMS);
  });
});

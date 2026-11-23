import { describe, expect, test } from "bun:test";
import { cleanHtmlForLLM } from "../apps/extension/lib/clean-html";

/** X のタイムラインに似た形。中身は作りもの。 */
const FEED = `
<div><article data-testid="tweet" role="article"><div><a href="/person1" class="x"><span>確かめ用の人1</span></a><span>@person1</span>
<a href="/person1/status/111"><time datetime="2026-11-16T18:02:11.000Z">3h</time></a></div>
<div lang="en"><span>We shipped the thing today.</span></div></article>
<article data-testid="tweet"><div><a href="/person2"><span>確かめ用の人2</span></a>
<a href="/person2/status/222"><time datetime="2026-11-16T15:40:00.000Z">5h</time></a></div>
<div lang="en"><span>Tip: use plan mode.</span></div></article></div>`;

describe("cleanHtmlForLLM", () => {
  test("a feed keeps where each post begins and ends", () => {
    const html = cleanHtmlForLLM(FEED);
    expect(html.match(/<article>/g)).toHaveLength(2);
    // 1つ目の投稿の中に、1人目の名前と本文があり、2人目の本文は無い。
    const first = html.slice(html.indexOf("<article>"), html.indexOf("</article>"));
    expect(first).toContain("確かめ用の人1");
    expect(first).toContain("We shipped the thing today.");
    expect(first).not.toContain("Tip: use plan mode.");
  });

  test("a post keeps its exact time and the link to itself", () => {
    const html = cleanHtmlForLLM(FEED);
    expect(html).toContain('<a href="/person1/status/111"><time datetime="2026-11-16T18:02:11.000Z">3h</time></a>');
  });

  test("attributes that only describe the page's own machinery are dropped", () => {
    const html = cleanHtmlForLLM(FEED);
    for (const gone of ["data-testid", "role=", "class=", "lang="]) expect(html).not.toContain(gone);
  });

  test("scripts, styles and event handlers never reach the model", () => {
    const html = cleanHtmlForLLM(
      `<article onclick="steal()"><script>steal()</script><style>p{color:red}</style><p style="color:red">本文</p><time datetime="2026-11-16T10:00:00Z" onclick="steal()">今日</time></article>`,
    );
    expect(html).toBe('<article><p>本文</p><time datetime="2026-11-16T10:00:00Z">今日</time></article>');
  });

  test("an empty post leaves nothing behind", () => {
    expect(cleanHtmlForLLM("<article><div></div></article><p>残る</p>")).toBe("<p>残る</p>");
  });

  test("given the page's address, links and pictures become absolute URLs the agent can copy as they are", () => {
    const html = cleanHtmlForLLM('<a href="/p/1">a</a><img src="//img.test/x.png" /><a>字だけ</a>', "https://site.test/list");
    expect(html).toBe('<a href="https://site.test/p/1">a</a><img src="https://img.test/x.png" /><a>字だけ</a>');
  });
});

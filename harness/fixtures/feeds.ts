/**
 * 確かめ用の RSS と Atom。harness/feed.test.ts と harness/test-extension.ts が使う。
 * どれも、本物でよく見る書き方を小さく真似たもの（CDATA、エスケープした HTML、相対リンク、日時の書き方の違い）。
 */

/** RSS 2.0。取れる記事は4つ（危ないリンクと、リンクにならない guid の2つは落ちる）。 */
export const RSS_20 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>確かめ用のブログ</title>
  <link>https://blog.test/</link>
  <description>確かめ用</description>
  <item>
    <title>Map&lt;string, number&gt; の使い方 &amp; その先</title>
    <link>https://blog.test/posts/map</link>
    <pubDate>Tue, 18 Nov 2026 09:00:00 +0900</pubDate>
    <dc:creator>山田</dc:creator>
    <description><![CDATA[<p>本文の<b>始め</b>。</p><script>alert(1)</script><style>p { color: red }</style>]]></description>
  </item>
  <item>
    <title>guid だけの記事</title>
    <guid isPermaLink="true">https://blog.test/posts/guid</guid>
    <pubDate>Wed, 19 Nov 2026 01:00:00 GMT</pubDate>
    <description>&lt;p&gt;エスケープされた &amp;amp; HTML&lt;/p&gt;</description>
  </item>
  <item>
    <title>相対リンクの記事</title>
    <link>/posts/relative</link>
    <pubDate>Mon, 17 Nov 2026 12:00:00 GMT</pubDate>
  </item>
  <item>
    <title>危ないリンク</title>
    <link>javascript:alert(1)</link>
  </item>
  <item>
    <title>日時の無い記事</title>
    <link>https://blog.test/posts/undated</link>
  </item>
  <item>
    <title>permalink でない guid</title>
    <guid isPermaLink="false">https://blog.test/not-a-link</guid>
  </item>
</channel>
</rss>`;

/** Atom。記事のリンクは rel="alternate"（rel="self" はフィード自身の場所）。日時は published を先に見る。 */
export const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="text">確かめ用の Atom</title>
  <link rel="self" href="https://atom.test/feed.atom"/>
  <link href="https://atom.test/"/>
  <author><name>フィードの著者</name></author>
  <updated>2026-11-18T10:00:00Z</updated>
  <entry>
    <title type="html">&lt;b&gt;太字&lt;/b&gt;の題</title>
    <link rel="self" href="https://atom.test/entries/1.atom"/>
    <link rel="alternate" type="text/html" href="https://atom.test/entries/1"/>
    <published>2026-11-18T08:00:00+09:00</published>
    <updated>2026-11-18T20:00:00+09:00</updated>
    <author><name>記事の著者</name></author>
    <summary type="html">&lt;p&gt;要約の&lt;em&gt;本文&lt;/em&gt;&lt;/p&gt;</summary>
  </entry>
  <entry>
    <title>xhtml の記事</title>
    <link href="https://atom.test/entries/2"/>
    <updated>2026-11-18T09:30:00Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>xhtml の<strong>中身</strong></p></div></content>
  </entry>
</feed>`;

/** RSS 1.0（RDF）。item は channel の中ではなく、隣に並ぶ。 */
export const RSS_10 = `<?xml version="1.0" encoding="UTF-8"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://rdf.test/">
    <title>確かめ用の RSS 1.0</title>
    <link>https://rdf.test/</link>
    <items><rdf:Seq><rdf:li rdf:resource="https://rdf.test/a"/><rdf:li rdf:resource="https://rdf.test/b"/></rdf:Seq></items>
  </channel>
  <item rdf:about="https://rdf.test/a">
    <title>リンクのある記事</title>
    <link>https://rdf.test/a</link>
    <dc:date>2026-11-18T07:00:00+09:00</dc:date>
    <dc:creator>佐藤</dc:creator>
  </item>
  <item rdf:about="https://rdf.test/b">
    <title>rdf:about だけの記事</title>
    <dc:date>2026-11-18T06:00:00+09:00</dc:date>
  </item>
</rdf:RDF>`;

/** RSS ではない、ふつうのページ。中に <feed> と書いてあっても、一番外が html なのでページ。 */
export const HTML_PAGE = `<!doctype html>
<html><head><title>ふつうのページ</title></head>
<body><feed>これは RSS ではない</feed><article><a href="/x">記事</a></article></body></html>`;

/** 記事が n 個ある RSS。新しい順に1時間ずつ古くなる。本文の長さも決められる。 */
export function manyItemsFeed(n: number, summaryChars = 50): string {
  const items = Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.UTC(2026, 10, 18, 23) - i * 3_600_000).toUTCString();
    return `<item><title>記事 ${i}</title><link>https://many.test/${i}</link><pubDate>${date}</pubDate><description>${"あ".repeat(summaryChars)}</description></item>`;
  });
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>たくさん</title><link>https://many.test/</link>${items.join("")}</channel></rss>`;
}

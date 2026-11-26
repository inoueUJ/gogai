/**
 * RSS と Atom を読んで、エージェントが読める HTML に直す。
 *
 * 使う人が「必ず読むページ」に RSS の URL を貼ったとき、拡張機能は窓を開かずに、ここで直接読む。
 * 窓を開くより速く、記事ごとの日時が正確で、使う人の画面にも何も出ない。
 *
 * chrome.* も node:* も読み込まない。拡張機能の裏側（lib/scraper.ts）と、harness（node-bridge.ts）の両方が使う。
 * 拡張機能の裏側（service worker）には、ブラウザの XML を読む機能（DOMParser）が無い。
 * だから、HTML の掃除（sanitize-html）が中で使っている htmlparser2 で読む。同じ版なので、部品は増えない。
 *
 * htmlparser2 にも RSS を読む関数（parseFeed）がある。使わないのは、Atom で、記事のリンクではなく
 * フィード自身のリンク（rel="self"）を拾うことがあり、日時も「出した日」ではなく「直した日」を取るから。
 */
import { FRESH_DAYS, isTooOld, type CatalogItem, type ScrapedPage } from '@gogai/agent-core';
import { DomUtils, parseDocument } from 'htmlparser2';

import { looksLikePerson } from './page-items';

type Element = ReturnType<typeof DomUtils.getElementsByTagName>[number];

export interface FeedItem {
  title: string;
  /** 記事そのものの URL。http か https だけ。 */
  link: string;
  /** 出した日時。世界標準時の ISO の形（2026-11-18T09:00:00.000Z）。フィードに無ければ、無し。 */
  date?: string;
  author?: string;
  /** 本文の始めの方を、字だけにしたもの。 */
  summary?: string;
  /** 記事の絵（https だけ）。紙面で記事の横に小さく出す。AI には渡さない。 */
  image?: string;
}

export interface Feed {
  title: string;
  /** フィードが指している、サイトのページ。 */
  site?: string;
  /** 新しい順。 */
  items: FeedItem[];
}

/** 1つのフィードから渡す記事の数。新しい順に、ここまで。 */
export const MAX_FEED_ITEMS = 30;
/**
 * 全部のフィードを合わせて、AI に渡す記事の数。料金が増えすぎないように。
 * 記事1つは500字ほど（本物のフィード6本で測った）。100件で、掃除したページ3枚ほど。
 */
export const MAX_FEED_ARTICLES = 100;
/** 記事1つの「ひとこと」の長さ（字数）。本文まるごとは渡さない。 */
export const MAX_SUMMARY_CHARS = 300;
/** 取りに行って、待つ長さ。 */
export const FEED_TIMEOUT_MS = 10_000;
/** 読む大きさの上限。超えた分は読まない（後ろの、古い記事が落ちるだけ）。 */
export const FEED_MAX_BYTES = 5 * 1024 * 1024;

/** 空白をまとめる。 */
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** HTML として読み、字だけにする。script と style の中身は捨てる。 */
function htmlToText(html: string): string {
  const doc = parseDocument(html);
  for (const el of DomUtils.getElementsByTagName((name) => name === 'script' || name === 'style', doc.children)) {
    DomUtils.removeElement(el);
  }
  return squash(DomUtils.textContent(doc));
}

/**
 * 字として読む。&amp; などは字に直すが、「<」は字のまま残す。
 * 題の「Map<string, number> の使い方」を、HTML のタグと取り違えて削らないため。
 */
function plainText(s: string): string {
  return htmlToText(s.replace(/</g, '&lt;'));
}

/**
 * 要素の中身を字にする。Atom は type（text、html、xhtml）で中身の書き方を名乗るので、それに従う。
 * RSS は名乗らない。題は字として、本文は HTML として読む（RSS の本文は、ふつう HTML が入っている）。
 */
function contentText(el: Element | undefined, defaultType: 'text' | 'html'): string {
  if (!el) return '';
  const type = (el.attribs.type ?? defaultType).toLowerCase();
  if (type === 'xhtml' || type.endsWith('xhtml+xml')) return squash(DomUtils.textContent(el));
  const raw = DomUtils.textContent(el);
  return type === 'html' || type === 'text/html' ? htmlToText(raw) : plainText(raw);
}

/** 子の中から、その名前の要素を1つ。孫は見ない。 */
function child(el: Element | undefined, name: string): Element | undefined {
  return el ? DomUtils.getElementsByTagName(name, el.children, false, 1)[0] : undefined;
}

/** 子の要素の、字そのもの（URL や日時を読むとき）。 */
function raw(el: Element | undefined, name: string): string {
  const found = child(el, name);
  return found ? squash(DomUtils.textContent(found)) : '';
}

/** フィードの URL を基準に、絶対の URL に直す。http と https 以外は捨てる。 */
function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Atom のリンクのうち、記事そのもの。rel が alternate か、書いていないもの（書いていなければ alternate）。 */
function atomLink(el: Element): string | undefined {
  return DomUtils.getElementsByTagName('link', el.children, false).find(
    (link) => (link.attribs.rel ?? 'alternate') === 'alternate' && link.attribs.href,
  )?.attribs.href;
}

/** RSS の記事のリンク。無ければ、URL の形をした guid か、RSS 1.0 の rdf:about。 */
function rssLink(item: Element): string | undefined {
  const link = child(item, 'link');
  const text = link ? squash(DomUtils.textContent(link)) || link.attribs.href : '';
  if (text) return text;
  const guid = child(item, 'guid');
  const id = guid ? squash(DomUtils.textContent(guid)) : '';
  if (guid && guid.attribs.isPermaLink !== 'false' && /^https?:\/\//i.test(id)) return id;
  return item.attribs['rdf:about'];
}

/**
 * 記事の絵。フィードによって置き場所が違う。
 * - RSS：<enclosure url type="image/…">、<media:thumbnail url>、<media:content url medium="image">
 * - Atom：<link rel="enclosure" type="image/…" href>、<media:thumbnail url>
 * - 動画のフィード：<media:group> の中の <media:thumbnail>
 * https の絵だけ使う。
 */
function itemImage(entry: Element, base: string): string | undefined {
  /**
   * 絵かどうか。type が image/… か、medium が image なら絵。type が絵でない種類（audio/mpeg など）なら絵ではない。
   * type が書いていないか、種類の形をしていないとき（実際に type="false" と書くフィードがある）は、
   * URL の終わり（.png、.jpg など）で決める。
   */
  const isImage = (el: Element, attr: 'url' | 'href') => {
    const type = (el.attribs.type ?? '').toLowerCase();
    if (el.attribs.medium === 'image' || type.startsWith('image/')) return true;
    if (/^[a-z]+\/[\w.+-]+$/.test(type) || el.attribs.medium) return false;
    try {
      return /\.(png|jpe?g|gif|webp|avif)$/i.test(new URL(el.attribs[attr] ?? '', base).pathname);
    } catch {
      return false;
    }
  };
  const candidates = [
    ...DomUtils.getElementsByTagName('enclosure', entry.children, false)
      .filter((el) => isImage(el, 'url'))
      .map((el) => el.attribs.url),
    ...DomUtils.getElementsByTagName('link', entry.children, false)
      .filter((el) => el.attribs.rel === 'enclosure' && isImage(el, 'href'))
      .map((el) => el.attribs.href),
    child(entry, 'media:thumbnail')?.attribs.url,
    ...DomUtils.getElementsByTagName('media:content', entry.children, false)
      .filter((el) => isImage(el, 'url'))
      .map((el) => el.attribs.url),
    child(child(entry, 'media:group'), 'media:thumbnail')?.attribs.url,
  ];
  for (const candidate of candidates) {
    const url = absolute(candidate, base);
    if (url?.startsWith('https://')) return url;
  }
  return undefined;
}

/** 日時を、世界標準時の ISO の形に揃える。読めなければ、無し。 */
function isoDate(s: string): string | undefined {
  if (!s) return undefined;
  const time = Date.parse(s);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/** 長すぎる字を切る。絵文字などを、途中で割らない。 */
function clip(s: string, max: number): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : s;
}

/**
 * RSS（0.9x、1.0、2.0）か Atom なら読む。違えば null。
 * HTML のページを渡しても null になる（一番外の要素が rss、feed、rdf:RDF でないから）。
 */
export function parseFeed(xml: string, feedUrl: string): Feed | null {
  const doc = parseDocument(xml, { xmlMode: true });
  const root = DomUtils.findOne(
    (el) => el.name === 'rss' || el.name === 'feed' || el.name === 'rdf:RDF',
    doc.children,
    false,
  );
  if (!root) return null;

  const atom = root.name === 'feed';
  const channel = atom ? root : (child(root, 'channel') ?? root);
  const feedAuthor = atom ? raw(child(root, 'author'), 'name') : '';
  const entries = atom
    ? DomUtils.getElementsByTagName('entry', root.children, false)
    : // RSS 2.0 は channel の中、RSS 1.0 は channel の隣に item がある。どちらも拾う。
      DomUtils.getElementsByTagName('item', root.children, true);

  const items: FeedItem[] = [];
  for (const entry of entries) {
    const link = absolute(atom ? atomLink(entry) : rssLink(entry), feedUrl);
    // リンクの無い記事は、ページに載せられない。
    if (!link) continue;
    const summary = atom
      ? contentText(child(entry, 'summary'), 'text') ||
        contentText(child(entry, 'content'), 'text') ||
        // YouTube の動画のフィードは、説明を media:group の中に置く。
        contentText(child(child(entry, 'media:group'), 'media:description'), 'text')
      : contentText(child(entry, 'description'), 'html') || contentText(child(entry, 'content:encoded'), 'html');
    // 題の無いフィードもある（短い投稿のフィードなど）。そのときは、本文の始めを題にする。
    const title = contentText(child(entry, 'title'), 'text') || clip(summary, 100) || link;
    const date = isoDate(
      atom
        ? raw(entry, 'published') || raw(entry, 'updated') || raw(entry, 'issued') || raw(entry, 'modified')
        : raw(entry, 'pubDate') || raw(entry, 'dc:date'),
    );
    const author = atom
      ? raw(child(entry, 'author'), 'name') || feedAuthor
      : plainText(raw(entry, 'dc:creator') || raw(entry, 'author'));
    const image = itemImage(entry, feedUrl);
    items.push({
      title,
      link,
      ...(date ? { date } : {}),
      ...(author ? { author } : {}),
      ...(summary ? { summary: clip(summary, MAX_SUMMARY_CHARS) } : {}),
      ...(image ? { image } : {}),
    });
  }

  // 新しい順。日時の無い記事は、フィードに書いてある順のまま、後ろに置く。
  // ISO の形は、字として比べれば、そのまま時の順になる。
  const dated = items.filter((item) => item.date).sort((a, b) => b.date!.localeCompare(a.date!));
  const undated = items.filter((item) => !item.date);

  const site = absolute(atom ? atomLink(root) : raw(channel, 'link'), feedUrl);
  return {
    title: contentText(child(channel, 'title'), 'text') || new URL(feedUrl).hostname,
    ...(site ? { site } : {}),
    items: [...dated, ...undated].slice(0, MAX_FEED_ITEMS),
  };
}

/** HTML の字と、属性の値に入れてよい形にする。 */
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * エージェントに渡す HTML。記事1つが <article> 1つ。題のリンク、<time datetime>、ひとこと。
 * 投稿と同じ部品（article と time）を使う。どれが新しいかは、号外が日時で決める（agent-core の page-model.ts）。
 * 字は全部、こちらで書き直してから入れる。フィードに書いてあったタグは、1つも通さない。
 * cut は、号外が先に抜いた記事の数。old は古すぎた記事、over は記事の数の上限（MAX_FEED_ARTICLES）を超えた分。
 * 空に見えるフィードや、記事の少ないフィードを、読めなかったと取り違えないように書く。
 */
export function feedToHtml(feed: Feed, feedUrl: string, cut: { old?: number; over?: number } = {}): string {
  const lines = [
    `<h1>${esc(feed.title)}</h1>`,
    `<p>フィード（RSS か Atom）。号外が ${esc(feedUrl)} から直接読んだ。記事1つが article 1つで、新しい順。</p>`,
  ];
  if (feed.site) lines.push(`<p>サイト：<a href="${esc(feed.site)}">${esc(feed.site)}</a></p>`);
  if (cut.old) lines.push(`<p>${FRESH_DAYS}日より古い記事は、紙面に載せられないので、号外が先に抜いた（${cut.old}件）。</p>`);
  if (cut.over) lines.push(`<p>全部のフィードで記事が多いので、号外が新しい方から${feed.items.length}件だけ渡した（${cut.over}件を抜いた）。</p>`);
  if (feed.items.length === 0) lines.push('<p>記事が1つも無い。</p>');
  for (const item of feed.items) {
    lines.push('<article>', `<h2><a href="${esc(item.link)}">${esc(item.title)}</a></h2>`);
    if (item.date) lines.push(`<time datetime="${esc(item.date)}">${esc(item.date)}</time>`);
    if (item.author) lines.push(`<p>書いた人：${esc(item.author)}</p>`);
    if (item.summary) lines.push(`<p>${esc(item.summary)}</p>`);
    lines.push('</article>');
  }
  return lines.join('\n');
}

/** 紙面を組み立てるときの、記事の事実（URL、日時、絵）。 */
export function feedItems(feed: Feed): CatalogItem[] {
  return feed.items.map((item) => ({
    url: item.link,
    ...(item.date ? { date: item.date } : {}),
    ...(item.image ? { image: item.image, ...(looksLikePerson(item.image) ? { person: true } : {}) } : {}),
  }));
}

/**
 * 記事を、全部のフィードを合わせて max 件までにする。各フィードから、新しい順に1件ずつ順に取る。
 * 新しい記事の多いフィード（月曜の会社のブログなど）が、ほかのフィードの分まで取らないように。
 */
export function shareArticles(feeds: Feed[], max = MAX_FEED_ARTICLES): Feed[] {
  const keep = feeds.map(() => 0);
  let total = 0;
  for (let round = 0; total < max; round++) {
    let took = false;
    for (const [i, feed] of feeds.entries()) {
      if (total < max && round < feed.items.length) {
        keep[i]! += 1;
        total += 1;
        took = true;
      }
    }
    if (!took) break;
  }
  return feeds.map((feed, i) => ({ ...feed, items: feed.items.slice(0, keep[i]) }));
}

/**
 * 読んでみた結果を、AI に渡すページにする。記事は、全部のフィードを合わせて MAX_FEED_ARTICLES 件まで（shareArticles）。
 * フィードでなかった URL は rest で返す。呼んだ側が、ブラウザで開く。
 * 拡張機能の裏側（lib/scraper.ts）と harness（node-bridge.ts）が、取り方だけ変えて、同じようにここを通る。
 */
export function feedPages(read: Array<{ url: string; result: FeedFetch }>): {
  pages: Array<ScrapedPage & { finalUrl: string }>;
  failed: Array<{ url: string; reason: string }>;
  rest: string[];
} {
  const feeds = read.flatMap(({ url, result }) => (result.kind === 'feed' ? [{ url, ...result }] : []));
  const shared = shareArticles(feeds.map((f) => f.feed));
  return {
    pages: feeds.map((f, i) => {
      const feed = shared[i]!;
      return {
        url: f.url,
        finalUrl: f.finalUrl,
        title: feed.title,
        html: feedToHtml(feed, f.finalUrl, { old: f.removedOld, over: f.feed.items.length - feed.items.length }),
        kind: 'feed' as const,
        items: feedItems(feed),
      };
    }),
    failed: read.flatMap(({ url, result }) => (result.kind === 'failed' ? [{ url, reason: result.reason }] : [])),
    rest: read.flatMap(({ url, result }) => (result.kind === 'page' ? [url] : [])),
  };
}

export type FeedFetch =
  /** RSS か Atom だった。古すぎる記事を抜いたフィードと、抜いた数を返す。HTML に直すのは feedPages。 */
  | { kind: 'feed'; finalUrl: string; feed: Feed; removedOld: number }
  /** RSS ではなかった（か、分からなかった）。ブラウザで、ページとして開く。 */
  | { kind: 'page' }
  /** 自分で RSS だと名乗ったのに、読めなかった。ブラウザでは開かない。 */
  | { kind: 'failed'; reason: string };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** 大きさの上限まで読む。上限を超えたら、そこで切る。 */
async function readCapped(res: Response, cap: number): Promise<Uint8Array> {
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= cap) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(Math.min(size, cap));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return out;
}

/** 字の決まり（charset）は、返事の名乗りか、XML の頭の encoding で決める。無ければ UTF-8。 */
function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder().decode(bytes.subarray(0, 256));
  const label =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/**
 * URL を1回取って、RSS か Atom なら読む。違えば { kind: 'page' } を返し、ブラウザに任せる。
 *
 * クッキーは送らない（credentials: 'omit'）。RSS は、ふつうログインしなくても読める。
 * ログインしないと見えないページ（SNS のリストなど）は、ここでは RSS ではないと分かるだけで、
 * 中身はブラウザが、ログインした状態で開いて読む。
 *
 * 紙面に載せられないほど古い記事（isTooOld）は、AI に渡す前にここで抜く。AI が選んでから号外が捨てると、
 * そのぶん AI の枠が無駄になる。日時の無い記事は、古いか分からないので残す。
 */
export async function fetchFeed(
  url: string,
  fetchFn: Fetch = (u, init) => fetch(u, init),
  now: Date = new Date(),
): Promise<FeedFetch> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      credentials: 'omit',
      redirect: 'follow',
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      headers: {
        accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1',
      },
    });
  } catch {
    // 届かなかった。RSS かどうか分からないので、ブラウザに任せる。
    return { kind: 'page' };
  }

  const type = res.headers.get('content-type') ?? '';
  // 自分で「RSS だ」と名乗っている。読めなければ失敗として伝え、ブラウザでは開かない。
  const saysFeed = /(rss|atom)\+xml/i.test(type);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return saysFeed ? { kind: 'failed', reason: `feed: HTTP ${res.status}` } : { kind: 'page' };
  }

  let text: string;
  try {
    text = decode(await readCapped(res, FEED_MAX_BYTES), type);
  } catch {
    return saysFeed ? { kind: 'failed', reason: 'feed: could not read it in time' } : { kind: 'page' };
  }

  const finalUrl = res.url || url;
  const feed = parseFeed(text, finalUrl);
  if (!feed) {
    return saysFeed ? { kind: 'failed', reason: 'feed: not a readable RSS or Atom document' } : { kind: 'page' };
  }
  const recent: Feed = { ...feed, items: feed.items.filter((item) => !isTooOld(item.date, now)) };
  return { kind: 'feed', finalUrl, feed: recent, removedOld: feed.items.length - recent.items.length };
}

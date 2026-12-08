/**
 * RSS と Atom を、取りに行って、読む。
 *
 * 使う人が「必ず読むページ」に RSS の URL を貼ったとき、拡張機能は窓を開かずに、ここで直接読む。
 * 窓を開くより速く、記事ごとの日時が正確で、使う人の画面にも何も出ない。
 *
 * ここでやるのは、読むことだけ。どの記事を紙面の候補にするか、どの記事を AI に渡すか、AI に渡す HTML は、
 * agent-core が決める（feed-plan.ts）。そこは枠と、覚えている見出しを知っていて、Chrome の外で試せるから。
 * だから、古い記事もここでは捨てない。新しい記事の少ないセクションの、席を埋めるのに要る。
 *
 * chrome.* も node:* も読み込まない。拡張機能の裏側（lib/scraper.ts）と、harness（node-bridge.ts）の両方が使う。
 * 拡張機能の裏側（service worker）には、ブラウザの XML を読む機能（DOMParser）が無い。
 * だから、HTML の掃除（sanitize-html）が中で使っている htmlparser2 で読む。同じ版なので、部品は増えない。
 *
 * htmlparser2 にも RSS を読む関数（parseFeed）がある。使わないのは、Atom で、記事のリンクではなく
 * フィード自身のリンク（rel="self"）を拾うことがあり、日時も「出した日」ではなく「直した日」を取るから。
 */
import type { Feed, FeedItem } from '@gogai/agent-core';
import { DomUtils, parseDocument } from 'htmlparser2';

import { looksLikePerson } from './page-items';

type Element = ReturnType<typeof DomUtils.getElementsByTagName>[number];

// フィードと記事の形は、agent-core が持つ（types.ts）。読む側（ここ）と、絞る側（feed-plan.ts）が、同じ形を使う。
export type { Feed, FeedItem };

/**
 * 1つのフィードから読む記事の数。新しい順に、ここまで。
 * AI に渡す数ではない。渡す数は、agent-core が別に決める（feed-plan.ts）。
 * 減らしても、速くも安くもならない（全部読んで並べてから切るので）。窓の余裕が減るだけ。
 */
export const MAX_FEED_ITEMS = 30;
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
      ...(image ? { image, ...(looksLikePerson(image) ? { person: true } : {}) } : {}),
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

/**
 * 読んでみた結果を、3つに分ける。読めたフィード、読めなかったもの、フィードでなかった URL（rest）。
 * rest は、呼んだ側が、あとでブラウザで開く。
 * 拡張機能の裏側（lib/scraper.ts）と harness（node-bridge.ts）が、取り方だけ変えて、同じようにここを通る。
 */
export function sortFeedReads(read: Array<{ url: string; result: FeedFetch }>): {
  feeds: Array<{ url: string; finalUrl: string; feed: Feed }>;
  failed: Array<{ url: string; reason: string }>;
  rest: string[];
} {
  return {
    feeds: read.flatMap(({ url, result }) =>
      result.kind === 'feed' ? [{ url, finalUrl: result.finalUrl, feed: result.feed }] : [],
    ),
    failed: read.flatMap(({ url, result }) => (result.kind === 'failed' ? [{ url, reason: result.reason }] : [])),
    rest: read.flatMap(({ url, result }) => (result.kind === 'page' ? [url] : [])),
  };
}

export type FeedFetch =
  /** RSS か Atom だった。読めた記事を、そのまま返す。古い記事も捨てない。 */
  | { kind: 'feed'; finalUrl: string; feed: Feed }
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
 */
export async function fetchFeed(url: string, fetchFn: Fetch = (u, init) => fetch(u, init)): Promise<FeedFetch> {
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
  return { kind: 'feed', finalUrl, feed };
}

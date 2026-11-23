/**
 * 掃除したページの HTML から、記事の候補（リンク）と、その日時と絵を抜き出す。
 *
 * 紙面の事実（URL、日時、絵）は、AI ではなく号外が持つ。AI は記事を選び、URL を写すだけ。
 * 号外は、AI が写した URL がここに本当にあるかを確かめ、日時と絵をここから埋める（agent-core の page-model.ts）。
 * だから、AI は新しい URL を作れない。URL に何かを埋めて外へ送る道も、絵の URL を書く道も無い。
 *
 * chrome.* も node:* も読み込まない。拡張機能の裏側（lib/scraper.ts）と harness の両方が使う。
 */
import type { CatalogItem } from '@gogai/agent-core';
import { DomUtils, parseDocument } from 'htmlparser2';

type Element = ReturnType<typeof DomUtils.getElementsByTagName>[number];

/** 1ページから覚える記事の数。ナビゲーションのリンクも混ざるので、多めに。 */
export const MAX_PAGE_ITEMS = 400;

/** 人の顔（アイコン）らしい絵の URL。丸く出す。 */
export function looksLikePerson(src: string): boolean {
  return /avatar|profile/i.test(src);
}

/** https の絵だけ使う。http の絵は、新しいタブ（https と同じ扱いの場所）で読めない。 */
function httpsImage(src: string | undefined): string | undefined {
  return src && /^https:\/\//i.test(src) ? src : undefined;
}

/** 一番近い、その名前の親。 */
function closest(el: Element, names: string[]): Element | undefined {
  for (let node = el.parent; node; node = node.parent) {
    if (node.type === 'tag' && names.includes((node as Element).name)) return node as Element;
  }
  return undefined;
}

function firstImage(el: Element): string | undefined {
  return httpsImage(DomUtils.findOne((n) => n.name === 'img' && Boolean(n.attribs.src), el.children, true)?.attribs.src);
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/**
 * リンクごとに、記事を1つ。同じ URL は1つにまとめる。
 *
 * - 日時：リンクの中の <time datetime>。無ければ、そのリンクを含む投稿（<article>）の <time datetime>。
 * - 絵：リンクの中の画像（記事の絵）。無ければ、投稿の中の最初の画像（SNS なら、ふつうは投稿した人の顔）。
 *   それも無ければ、リンクを含むリストの1行（<li>）か <figure> の中の最初の画像。
 *   URL に avatar や profile が入っていれば、人の顔として丸く出す。
 */
export function itemsFromHtml(html: string): CatalogItem[] {
  const doc = parseDocument(html);
  const items = new Map<string, CatalogItem>();

  for (const a of DomUtils.getElementsByTagName('a', doc.children, true)) {
    const url = a.attribs.href;
    if (!url || !/^https?:\/\//i.test(url)) continue;

    const post = closest(a, ['article']);
    const time =
      DomUtils.findOne((n) => n.name === 'time' && Boolean(n.attribs.datetime), a.children, true) ??
      (post ? DomUtils.findOne((n) => n.name === 'time' && Boolean(n.attribs.datetime), post.children, true) : null);
    const date = isoDate(time?.attribs.datetime);

    const own = firstImage(a);
    const fromPost = own ? undefined : post && firstImage(post);
    const box = own || fromPost ? undefined : closest(a, ['li', 'figure']);
    const image = own ?? fromPost ?? (box && firstImage(box));
    // 人の顔かどうかは、URL で決める。ニュースサイトも記事の一覧を <article> で書くので、
    // 「投稿の中の最初の画像」だけでは、記事の絵と区別がつかない。
    const person = Boolean(image && looksLikePerson(image));

    const known = items.get(url);
    if (known) {
      // 同じ記事へのリンクが、絵の付いた所と、字だけの所の両方にあることが多い。足りない方を埋める。
      if (!known.date && date) known.date = date;
      if (!known.image && image) Object.assign(known, { image, ...(person ? { person } : {}) });
      continue;
    }
    if (items.size >= MAX_PAGE_ITEMS) continue;
    items.set(url, {
      url,
      ...(date ? { date } : {}),
      ...(image ? { image } : {}),
      ...(person ? { person } : {}),
    });
  }
  return [...items.values()];
}

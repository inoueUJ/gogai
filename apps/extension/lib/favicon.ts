/**
 * そのサイトのアイコン（タブに出る絵）の場所。Chrome が覚えているものを借りる（favicon の権限）。
 * 絵そのものは、この拡張機能に入れていない。1度も開いたことの無いサイトは、地球儀の絵になる。
 * 帯のリンクと、紙面のセクションの見出しと、絵の無い記事が使う。
 */
export function faviconUrl(pageUrl: string): string {
  return `chrome-extension://${browser.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
}

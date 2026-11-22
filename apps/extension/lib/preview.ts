/**
 * 新しいタブと、表示用の sandbox ページ（entrypoints/preview.sandbox）の間の約束。
 * 2つは別の出どころ（origin）なので、話す手段は postMessage だけ。
 */

/** sandbox ページの場所。WXT が、フォルダの名前 preview.sandbox から作る。manifest の sandbox.pages に載る。 */
export const PREVIEW_PAGE = '/preview.html';

/**
 * sandbox → 新しいタブ。
 * - ready: 「聞く準備ができた」。これを待ってから送るので、読み込みの順番に頼らない。
 * - height: 「中身の高さは、いまこれ」。親は枠をこの高さにする。枠の中ではスクロールさせず、
 *   タブ全体を1本のスクロールにするため。
 */
export type SandboxMsg = { kind: 'ready' } | { kind: 'height'; height: number };

/** 新しいタブ → sandbox。code は、transpile.ts が直した CommonJS。 */
export type PreviewMsg = { kind: 'render'; code: string };

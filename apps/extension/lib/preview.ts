/**
 * 新しいタブと、表示用の sandbox ページ（entrypoints/preview.sandbox）の間の約束。
 * 2つは別の出どころ（origin）なので、話す手段は postMessage だけ。
 */

/** sandbox ページの場所。WXT が、フォルダの名前 preview.sandbox から作る。manifest の sandbox.pages に載る。 */
export const PREVIEW_PAGE = '/preview.html';

/** sandbox → 新しいタブ。「聞く準備ができた」。これを待ってから送るので、読み込みの順番に頼らない。 */
export type SandboxMsg = { kind: 'ready' };

/** 新しいタブ → sandbox。code は、transpile.ts が直した CommonJS。 */
export type PreviewMsg = { kind: 'render'; code: string };

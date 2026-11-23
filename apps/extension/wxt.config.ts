import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
/**
 * 拡張機能のページ（新しいタブ）の決まり。
 *
 * 紙面は、AI が書いたコードではなく、号外が組み立てたデータを、号外自身の部品で描く（components/Paper.tsx）。
 * だから、AI のコードを閉じ込める表示用の sandbox は無い。
 * - img-src：記事の絵は https のものだけ。サイトのアイコンは、拡張機能の中の _favicon から借りる（'self'）。
 *   絵の URL は、AI ではなく号外が、読んだページやフィードから自分で抜き出したもの（lib/page-items.ts）。
 * - frame-src：枠は使わない。
 * 開発中は、WXT がここの script-src に開発サーバーを足す。
 */
function pagesCsp(dev: boolean): string {
  return [
    `script-src 'self'${dev ? " 'wasm-unsafe-eval'" : ''}`,
    "object-src 'self'",
    "img-src 'self' https:",
    "frame-src 'none'",
  ].join('; ');
}

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode }) => ({
    name: '号外',
    description: '閲覧履歴から、今日の自分向けニュースを新しいタブに出す。',
    permissions: [
      'history', // 履歴を読む
      'tabs', // ページを開いて、読み込みが終わるのを見る
      'scripting', // 開いたページに、中身を取るスクリプトを差し込む
      'webRequest', // 取ったページが、どのアドレスから届いたかを見る（見るだけ。書き換えない）
      'storage', // API キー、設定、できたページを保存する
      'search', // 帯の検索窓から、Chrome の既定の検索エンジンで検索する
      'favicon', // 帯のリンクと紙面に、Chrome が覚えている各サイトのアイコンを出す
      'alarms', // 1分おきの目覚まし。朝の自動作成と、裏が止まったあとの再開
      'notifications', // タブが1つも開いていないときに、自動作成の失敗を知らせる
    ],
    // エージェントがどのサイトを選ぶかは、動かすまでわからない。だから全部のサイトに差し込めるようにする。
    host_permissions: ['<all_urls>'],
    content_security_policy: {
      extension_pages: pagesCsp(mode === 'development'),
    },
  }),
});

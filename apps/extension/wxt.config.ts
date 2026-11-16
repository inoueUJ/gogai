import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
/**
 * 表示用の sandbox ページ（entrypoints/preview.sandbox）の決まり。
 * モデルが書いたコードを動かす場所なので、できることを1つずつ決める。
 */
function sandboxCsp(dev: boolean): string {
  // 開発中だけ、WXT の開発サーバー（書き換えたら自動で読み直す仕組み）と話せるようにする。
  const devServer = dev ? ' http://localhost:*' : '';
  return [
    // 枠に許すこと。allow-same-origin を入れないので、出どころは「どこでもない」のまま。
    // リンクは、押したときだけタブ全体を移せる。新しいタブで開いたリンクは、ふつうのタブになる。
    'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation',
    // ここに書かなかった種類の読み込みは、全部だめ。
    "default-src 'none'",
    // 文字列をコードとして動かすのを許す（unsafe-eval）。これのために sandbox ページにしている。
    `script-src 'self' 'unsafe-eval'${dev ? " 'unsafe-inline'" : ''}${devServer}`,
    // ページは、その場に書いたスタイルだけを使う（prompt.ts の決まり）。
    `style-src 'self' 'unsafe-inline'${devServer}`,
    // 記事の画像は、外から読み込む。
    'img-src https: data:',
    // fetch、XMLHttpRequest、WebSocket、sendBeacon を止める。
    // ページは通信しない。通信するコードがあれば、それは取ってきたページに仕込まれたもの。
    `connect-src ${dev ? 'ws://localhost:* http://localhost:*' : "'none'"}`,
    // 検索の入力欄などが、https のサイトへ送るのは許す。
    'form-action https:',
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
      'alarms', // 1分おきの目覚まし。朝の自動作成と、裏が止まったあとの再開
      'notifications', // タブが1つも開いていないときに、自動作成の失敗を知らせる
    ],
    // エージェントがどのサイトを選ぶかは、動かすまでわからない。だから全部のサイトに差し込めるようにする。
    host_permissions: ['<all_urls>'],
    content_security_policy: { sandbox: sandboxCsp(mode === 'development') },
  }),
});

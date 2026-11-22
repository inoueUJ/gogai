import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
/**
 * 表示用の sandbox ページ（entrypoints/preview.sandbox）の決まり。
 * モデルが書いたコードを動かす場所なので、できることを1つずつ決める。
 *
 * 守りたいこと：ページのコードが、読んだ内容を外へ運べないこと。
 * ページは、取ってきたページを読んだモデルが書く。取ってきたページに命令が仕込まれていれば、
 * 「中身を URL に載せて外へ送るコード」が入りうる。だから、押さなくても出られる道を塞ぐ。
 * 塞げているかは、pnpm extension:egress（harness/check-egress.ts）が、実際に出ようとして確かめる。
 *
 * 塞げていない道が2つある（harness/check-egress.ts の KNOWN_OPEN）。
 * - allow-popups：リンクを新しいタブで開く（⌘クリック）ために要る。その代わり、コードが自分で窓を開ける。
 * - WebRTC：CSP の connect-src では止まらない。
 */
function sandboxCsp(dev: boolean): string {
  // 開発中だけ、WXT の開発サーバー（書き換えたら自動で読み直す仕組み）と話せるようにする。
  const devServer = dev ? ' http://localhost:*' : '';
  return [
    // 枠に許すこと。allow-same-origin を入れないので、出どころは「どこでもない」のまま。
    // リンクは、押したときだけタブ全体を移せる。新しいタブで開いたリンクは、ふつうのタブになる。
    // allow-forms は入れない。フォームは、コードが自分で送れてしまう。検索窓は帯（Header）にある。
    'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation',
    // ここに書かなかった種類の読み込みは、全部だめ。
    "default-src 'none'",
    // 文字列をコードとして動かすのを許す（unsafe-eval）。これのために sandbox ページにしている。
    `script-src 'self' 'unsafe-eval'${dev ? " 'unsafe-inline'" : ''}${devServer}`,
    // 見た目は、拡張機能が持つ（preview.sandbox/page.css）。ページは style を書かない決まり（prompt.ts）。
    `style-src 'self' 'unsafe-inline'${devServer}`,
    // 画像は読み込まない。ページは画像を置かない決まりで、見た目の CSS も画像を使わない。
    // 画像の URL は、中身を外へ運べる（<img>、new Image()、CSS の背景、先読み）。
    "img-src 'none'",
    // fetch、XMLHttpRequest、WebSocket、sendBeacon を止める。
    // ページは通信しない。通信するコードがあれば、それは取ってきたページに仕込まれたもの。
    `connect-src ${dev ? 'ws://localhost:* http://localhost:*' : "'none'"}`,
    // フォームの送り先は、どこも許さない。
    "form-action 'none'",
    // 先読み（<link rel="prefetch">）のための行は、書かない。Chrome は、もう prefetch-src を読まない。
    // 先読みは、上のどれか1つでも外の場所を許していると通る（画像を https: で許していた間は、通っていた）。
    // いまは、外を許す行が1つも無いので通らない。これも pnpm extension:egress が見張っている。
  ].join('; ');
}

/**
 * 拡張機能のページ（新しいタブ）の決まり。
 * 足したのは frame-src だけ。表示用の枠が、自分でよそのサイトへ移るのを止める。
 * 枠の中のコードは location を書き換えられる。それは枠の側の CSP では止められず、枠を置いた側の決まりで止める。
 * 止めないと、中身を URL に載せて外へ出せるうえ、移った先のページが、新しいタブの中に出てしまう。
 * 開発中は、WXT がここの script-src に開発サーバーを足す。
 */
function pagesCsp(dev: boolean): string {
  return [`script-src 'self'${dev ? " 'wasm-unsafe-eval'" : ''}`, "object-src 'self'", "frame-src 'self'"].join('; ');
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
      'favicon', // 帯のリンクに、Chrome が覚えている各サイトのアイコンを出す
      'alarms', // 1分おきの目覚まし。朝の自動作成と、裏が止まったあとの再開
      'notifications', // タブが1つも開いていないときに、自動作成の失敗を知らせる
    ],
    // エージェントがどのサイトを選ぶかは、動かすまでわからない。だから全部のサイトに差し込めるようにする。
    host_permissions: ['<all_urls>'],
    content_security_policy: {
      extension_pages: pagesCsp(mode === 'development'),
      sandbox: sandboxCsp(mode === 'development'),
    },
  }),
});

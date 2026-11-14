import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: '号外',
    description: '閲覧履歴から、今日の自分向けニュースを新しいタブに出す。',
    permissions: [
      'history', // 履歴を読む
      'tabs', // ページを開いて、読み込みが終わるのを見る
      'scripting', // 開いたページに、中身を取るスクリプトを差し込む
      'webRequest', // 取ったページが、どのアドレスから届いたかを見る（見るだけ。書き換えない）
      'storage', // API キー、設定、できたページを保存する
      'alarms', // 1分おきの目覚まし。朝の自動作成と、裏が止まったあとの再開
      'notifications', // タブが1つも開いていないときに、自動作成の失敗を知らせる
    ],
    // エージェントがどのサイトを選ぶかは、動かすまでわからない。だから全部のサイトに差し込めるようにする。
    host_permissions: ['<all_urls>'],
  },
});

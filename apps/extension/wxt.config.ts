import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: '号外',
    description: '閲覧履歴から、今日の自分向けニュースを新しいタブに出す。',
    permissions: [
      'history', // 履歴を読む
      'storage', // API キーを保存する
    ],
  },
});

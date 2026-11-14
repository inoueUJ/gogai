/**
 * 拡張機能が保存するものを、1か所にまとめる。
 * 全部 chrome.storage.local に入る。API キーも同じ。
 * 暗号化はされないので、このブラウザを触れる人なら読める。
 * 自分で動かす道具ならこれでよい。配るならだめ。
 */
export const KEYS = {
  apiKey: 'apiKey',
} as const;

export interface Settings {
  apiKey: string | null;
}

export async function loadSettings(): Promise<Settings> {
  const s = await browser.storage.local.get([KEYS.apiKey]);
  return {
    apiKey: (s[KEYS.apiKey] as string | undefined) ?? null,
  };
}

export async function saveSetting<K extends 'apiKey'>(key: K, value: Settings[K]): Promise<void> {
  await browser.storage.local.set({ [KEYS[key]]: value });
}

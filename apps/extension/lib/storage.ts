import { STORAGE_KEYS as AGENT_KEYS, type KVStore } from '@gogai/agent-core';

/**
 * 拡張機能が保存するものを、1か所にまとめる。
 * 全部 chrome.storage.local に入る。API キーも同じ。
 * 暗号化はされないので、このブラウザを触れる人なら読める。
 * 自分で動かす道具ならこれでよい。配るならだめ。
 */
export const KEYS = {
  // agent-core が覚えるもの（キー、エージェントと環境の ID、動いているセッション、送ったファイル）
  ...AGENT_KEYS,
} as const;

export interface Settings {
  apiKey: string | null;
}

/** agent-core が ID を覚えるための KVStore。harness ではファイル、ここでは chrome.storage.local。 */
export const extensionStore: KVStore = {
  async get<T>(key: string): Promise<T | undefined> {
    const result = await browser.storage.local.get(key);
    return result[key] as T | undefined;
  },
  async set(key: string, value: unknown): Promise<void> {
    await browser.storage.local.set({ [key]: value });
  },
  async remove(key: string): Promise<void> {
    await browser.storage.local.remove(key);
  },
};

export async function loadSettings(): Promise<Settings> {
  const s = await browser.storage.local.get([KEYS.apiKey]);
  return {
    apiKey: (s[KEYS.apiKey] as string | undefined) ?? null,
  };
}

export async function saveSetting<K extends 'apiKey'>(key: K, value: Settings[K]): Promise<void> {
  await browser.storage.local.set({ [KEYS[key]]: value });
}

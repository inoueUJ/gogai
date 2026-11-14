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
  homepage: 'homepageData',
  /** 作っている様子の写し。裏が眠っている間に開いたタブが、すぐに表示するため。間をあけて保存する。 */
  buildSnapshot: 'buildSnapshot',
  autoRebuild: 'autoRebuild',
  /** 最後に自動で作ろうとした時刻（成功しても失敗しても）。 */
  lastAutoBuildAttempt: 'lastAutoBuildAttempt',
} as const;

export interface Homepage {
  /** エージェントが書いた TSX のコード。そのまま保存する。 */
  code: string;
  /** 作った時刻。 */
  timestamp: string;
}

export interface Settings {
  apiKey: string | null;
  /** 何も保存されていなければ、有効。切りたい人が切る作り。 */
  autoRebuild: boolean;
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
  const s = await browser.storage.local.get([KEYS.apiKey, KEYS.autoRebuild]);
  return {
    apiKey: (s[KEYS.apiKey] as string | undefined) ?? null,
    autoRebuild: s[KEYS.autoRebuild] !== false,
  };
}

export async function saveSetting<K extends 'apiKey' | 'autoRebuild'>(key: K, value: Settings[K]): Promise<void> {
  await browser.storage.local.set({ [KEYS[key]]: value });
}

export async function loadHomepage(): Promise<Homepage | undefined> {
  return extensionStore.get<Homepage>(KEYS.homepage);
}

export async function saveHomepage(code: string): Promise<void> {
  const homepage: Homepage = { code, timestamp: new Date().toISOString() };
  await extensionStore.set(KEYS.homepage, homepage);
}

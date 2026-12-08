import {
  DEFAULT_BLOCKED_SITES,
  DEFAULT_MODEL,
  MODEL_CHOICES,
  STORAGE_KEYS as AGENT_KEYS,
  readPinnedInfo,
  type HomepageModel,
  type KVStore,
  type PageModel,
  type PinnedGroup,
  type PinnedInfo,
} from '@gogai/agent-core';

/**
 * 拡張機能が保存するものを、1か所にまとめる。
 * 全部 chrome.storage.local に入る。API キーも同じ。
 * 暗号化はされないので、このブラウザを触れる人なら読める。
 * 自分で動かす道具ならこれでよい。配るならだめ。
 */
export const KEYS = {
  // agent-core が覚えるもの（キー、エージェントと環境の ID、動いているセッション、送ったファイル、載せた記事、必ず読むページの名前、フィードの記事の見出し）
  ...AGENT_KEYS,
  homepage: 'homepageData',
  blockedSites: 'blockedSites',
  pinnedUrls: 'pinnedUrls',
  pinnedGroups: 'pinnedGroups',
  model: 'model',
  /** 作っている様子の写し。裏が眠っている間に開いたタブが、すぐに表示するため。間をあけて保存する。 */
  buildSnapshot: 'buildSnapshot',
  autoRebuild: 'autoRebuild',
  /** 最後に自動で作ろうとした時刻（成功しても失敗しても）。 */
  lastAutoBuildAttempt: 'lastAutoBuildAttempt',
} as const;

export interface Homepage {
  /** 号外が組み立てた紙面（agent-core の page-model.ts）。新しいタブが、このまま描く。 */
  page: PageModel;
  /** 作った時刻。 */
  timestamp: string;
}

export interface Settings {
  apiKey: string | null;
  blockedSites: string[];
  /**
   * 必ず読むページ。履歴からは出てこない「誰を読むか」を、人が URL で渡す。ページの URL でも、フィードの URL でもよい。
   * フィードは窓を開かずに読み、それ以外は窓を前に出して読む（lib/read-pages.ts）。
   */
  pinnedUrls: string[];
  /**
   * 枠。必ず読むページのいくつかを、名前を付けてまとめたもの。紙面で1つのセクションになる。
   * URL の並び（pinnedUrls）とは別に保存する。これが消えても、URL は残り、サイトごとのセクションに戻るだけ。
   */
  pinnedGroups: PinnedGroup[];
  model: HomepageModel;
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

/** 保存してあった枠。形が崩れているものは、無いものとして扱う。 */
function readGroups(saved: unknown): PinnedGroup[] {
  if (!Array.isArray(saved)) return [];
  return saved.filter(
    (g): g is PinnedGroup =>
      Boolean(g) && typeof g.name === 'string' && Array.isArray(g.urls) && g.urls.every((u: unknown) => typeof u === 'string'),
  );
}

export async function loadSettings(): Promise<Settings> {
  const s = await browser.storage.local.get([
    KEYS.apiKey,
    KEYS.blockedSites,
    KEYS.pinnedUrls,
    KEYS.pinnedGroups,
    KEYS.model,
    KEYS.autoRebuild,
  ]);
  const model = s[KEYS.model] as string | undefined;
  return {
    apiKey: (s[KEYS.apiKey] as string | undefined) ?? null,
    blockedSites: (s[KEYS.blockedSites] as string[] | undefined) ?? [...DEFAULT_BLOCKED_SITES],
    pinnedUrls: (s[KEYS.pinnedUrls] as string[] | undefined) ?? [],
    pinnedGroups: readGroups(s[KEYS.pinnedGroups]),
    // 保存してあるモデルが、もう選べないものだったら、既定に戻す。
    model: MODEL_CHOICES.find((m) => m.id === model)?.id ?? DEFAULT_MODEL,
    autoRebuild: s[KEYS.autoRebuild] !== false,
  };
}

export async function saveSetting<
  K extends
    | 'apiKey'
    | 'blockedSites'
    | 'pinnedUrls'
    | 'pinnedGroups'
    | 'model'
    | 'autoRebuild',
>(key: K, value: Settings[K]): Promise<void> {
  await browser.storage.local.set({ [KEYS[key]]: value });
}

/**
 * 前に作った紙面。前の形（エージェントが書いたコード）のままなら、無いものとして扱う。
 * 前の形は、もう描けない。次に作るまで「今日のページを作る」が出る。
 */
export async function loadHomepage(): Promise<Homepage | undefined> {
  const saved = await extensionStore.get<Partial<Homepage>>(KEYS.homepage);
  return saved?.page?.version === 2 && typeof saved.timestamp === 'string' ? (saved as Homepage) : undefined;
}

/**
 * 必ず読むページの、名前と読み方。前に作ったときに分かったこと。書くのは agent-core（作り終わり）、ここは読むだけ。
 * 1度も作っていなければ、空。
 */
export async function loadPinnedInfo(): Promise<PinnedInfo> {
  return readPinnedInfo(await extensionStore.get<unknown>(KEYS.pinnedInfo));
}

export async function saveHomepage(page: PageModel): Promise<void> {
  const homepage: Homepage = { page, timestamp: new Date().toISOString() };
  await extensionStore.set(KEYS.homepage, homepage);
}

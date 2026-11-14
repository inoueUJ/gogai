/**
 * エージェントを動かす側が、どこであっても共有する約束ごと。
 *
 * この箱は、自分がどこで動いているかを知らない。
 * 拡張機能は chrome.history から、試すための道具はにせのデータから、同じ形のものを渡す。
 * この箱の中では、chrome も browser も node:* も読み込まない。
 */

/** 1サイト分の履歴を、Claude に送れる大きさまで削ったもの。 */
export interface SiteDigest {
  domain: string;
  visits: number;
  pages: number;
  /** 日付の文字列。モデルは、機械向けの数字より日付の方が考えやすい。 */
  lastVisit: string;
  score: number;
  /** 上限つき。urls は全部捨てる。 */
  sampleTitles: string[];
}

export interface GetHistoryResult {
  windowDays: number;
  /** モデルに見えていない分の大きさ。これが無いと、モデルは渡されたものを全部だと思い込む。 */
  totalSitesSeen: number;
  sites: SiteDigest[];
}

/** 削る前の、1サイト分の履歴。 */
export interface RawSiteMetadata {
  domain: string;
  totalVisits: number;
  uniquePages: number;
  lastVisitTime: number;
  averageVisitsPerDay: number;
  titles: string[];
  urls: string[];
  relevanceScore: number;
}

/**
 * 最小限の保存場所。拡張機能では chrome.storage.local、harness では JSON ファイル。
 * この箱は「読む、書く、消す」ができることだけを知っていて、実物がどこにあるかは知らない。
 */
export interface KVStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/**
 * 本物のブラウザにしかできないこと。
 * それ以外にエージェントが要るもの（ファイルの置き場、grep、read）は、Anthropic 側の作業場が持つ。
 * 足場：ページを取ってくる getPageHtml は 5d で足す。
 */
export interface BrowserBridge {
  getHistory(args: {
    daysToAnalyze: number;
    maxResults: number;
  }): Promise<{ sites: RawSiteMetadata[]; totalSitesSeen: number }>;
}

export type RunPhase =
  | 'setup'
  | 'session-create'
  | 'thinking'
  | 'history'
  | 'scraping'
  | 'analyzing'
  | 'writing'
  | 'cleanup'
  | 'done'
  | 'error';

/** 進み具合を、動かす側に知らせる口。ターミナルに出すか、画面に出すかは、動かす側が決める。 */
export interface RunCallbacks {
  onPhase?(phase: RunPhase, detail?: string): void;
  /** エージェントが話した文章。流れてきた順に届く。 */
  onText?(text: string): void;
  onLog?(line: string): void;
}

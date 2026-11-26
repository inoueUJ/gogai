/**
 * エージェントを動かす側が、どこであっても共有する約束ごと。
 *
 * この箱は、自分がどこで動いているかを知らない。
 * 拡張機能は chrome.history から、試すための道具はにせのデータから、同じ形のものを渡す。
 * この箱の中では、chrome も browser も node:* も読み込まない。
 */
import type { PageModel } from './page-model';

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

/** 作業場に置いたページ。HTML そのものは作業場にあり、ここには場所と大きさだけがある。 */
export interface PageRef {
  url: string;
  title: string;
  /**
   * 作業場が実際に決めた場所。resources.add() の返事から読む。
   * 頼んだ場所ではない。API はどのファイルも /mnt/session/uploads/ の下に置き直すので、
   * /workspace/x.html と頼むと /mnt/session/uploads/workspace/x.html になる。
   */
  mountPath: string;
  /** モデルが「まず grep するか、全部読むか」を選ぶための大きさ。 */
  bytes: number;
  /**
   * "feed" なら、RSS や Atom を読んで、記事の一覧に直したもの。AI が始める前に、号外が作業場に置く。
   * エージェントは、指示文の「フィードの記事」の決まりで読む。
   */
  kind?: 'feed';
}

export interface GetPageHtmlResult {
  pages: PageRef[];
  /** 隠さずに伝える。一部が失敗したことは、モデルに要る情報。 */
  failed: Array<{ url: string; reason: string }>;
}

/**
 * 号外が、読んだページやフィードから自分で抜き出した、記事1つ分の事実。AI は書かない。
 * 紙面に載せるとき、AI が写した URL をこれと突き合わせ、日時と絵をここから埋める（page-model.ts）。
 */
export interface CatalogItem {
  /** 記事の URL。AI に渡した HTML に書いてあるのと同じ、絶対の URL。 */
  url: string;
  /** 日時（世界標準時の ISO の形）。フィードの日時か、ページの <time datetime>。無ければ無し。 */
  date?: string;
  /** 記事の絵か、投稿した人の顔の URL。https だけ。 */
  image?: string;
  /** image が、投稿した人の顔。 */
  person?: boolean;
}

/** 取ってきたページ1枚分。 */
export interface ScrapedPage {
  url: string;
  /** 転送のあと、最終的に着いた場所。動かす側がわかるときだけ。 */
  finalUrl?: string;
  /** ブラウザがそのページのためにつないだアドレス。動かす側がわかるときだけ。 */
  ip?: string;
  title: string;
  html: string;
  /** RSS や Atom を、ページとして開かずに、フィードとして読んだもの。 */
  kind?: 'feed';
  /** html の中の記事（リンク）と、その日時と絵。 */
  items?: CatalogItem[];
}

/**
 * 本物のブラウザにしかできないこと、2つ。
 * それ以外にエージェントが要るもの（ファイルの置き場、grep、read）は、Anthropic 側の作業場が持つ。
 */
export interface BrowserBridge {
  getHistory(args: {
    daysToAnalyze: number;
    maxResults: number;
  }): Promise<{ sites: RawSiteMetadata[]; totalSitesSeen: number }>;

  /**
   * 必ず読むページを、フィード（RSS か Atom）として読んでみる。窓は開かない。AI が始める前に1回だけ呼ぶ。
   * 記事は、全部のフィードを合わせて上限まで。フィードでなかった URL は rest で返す（あとで getPageHtml で開く）。
   */
  readFeeds(urls: string[]): Promise<{ pages: ScrapedPage[]; failed: Array<{ url: string; reason: string }>; rest: string[] }>;

  getPageHtml(args: {
    urls: string[];
    loadDelayMs: number;
    /**
     * urls のうち、使う人が「必ず読むページ」に貼ったページ（フィードでなかったもの）。urls と同じ書き方で入っている。
     * 動かす側は、読み方を変える印に使う（見える所で開く、など）。
     */
    pinned?: string[];
  }): Promise<{ pages: ScrapedPage[]; failed: Array<{ url: string; reason: string }> }>;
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

export interface HomepageBuildResult {
  /** 組み立てた紙面。セクションが1つも無いこともある（載せられる記事が無かった）。 */
  page: PageModel;
  sessionId: string;
  /** AI が書いたデータの出どころ。作業場に書かれたファイルか、最後の文章の中か。 */
  source: 'session-output' | 'message-fence';
}

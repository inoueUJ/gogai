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
  /** フィードのときだけ。このファイルに入っている記事の数。AI は、この全部に見出しを書く。 */
  articles?: number;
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
  /**
   * 元の題。フィードの記事にだけ入る。AI が見出しを書かなかった記事を、紙面から落とさずに、この題で出すため。
   * ページから抜き出した記事には無い（ページのリンクの字は、題とは限らない）。
   */
  title?: string;
}

/** フィードの記事1つ。拡張機能（lib/feed.ts）が RSS や Atom から読んだもの。 */
export interface FeedItem {
  title: string;
  /** 記事そのものの URL。http か https だけ。 */
  link: string;
  /** 出した日時。世界標準時の ISO の形（2026-11-18T09:00:00.000Z）。フィードに無ければ、無し。 */
  date?: string;
  author?: string;
  /** 本文の始めの方を、字だけにしたもの。 */
  summary?: string;
  /** 記事の絵（https だけ）。紙面で記事の横に小さく出す。AI には渡さない。 */
  image?: string;
  /** image が、人の顔らしい。丸く出す。 */
  person?: boolean;
}

export interface Feed {
  title: string;
  /** フィードが指している、サイトのページ。 */
  site?: string;
  /** 新しい順。日時の無い記事は、フィードに書いてある順のまま、後ろ。 */
  items: FeedItem[];
}

/**
 * 読めたフィード1つ。動かす側（BrowserBridge の readFeeds）は、読むだけ。
 * どの記事を紙面の候補にし、どの記事を AI に渡すかは、agent-core が決める（feed-plan.ts）。
 */
export interface ReadFeed {
  /** 使う人が貼った URL。 */
  url: string;
  /** 転送のあと、最終的に着いた場所。 */
  finalUrl: string;
  /** そのフィードが届いたアドレス。動かす側がわかるときだけ。 */
  ip?: string;
  feed: Feed;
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
   * 返すのは、読めたフィードそのもの。記事を絞るのも、HTML に直すのも、呼んだ側（orchestrator.ts）がやる。
   * フィードでなかった URL は rest で返す（あとで getPageHtml で開く）。
   */
  readFeeds(urls: string[]): Promise<{ feeds: ReadFeed[]; failed: Array<{ url: string; reason: string }>; rest: string[] }>;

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
  /** フィードの記事を、AI がどれだけ書いたか。記録の行と同じ数。試すための道具（harness）が確かめに使う。 */
  feeds: {
    /** AI に渡した記事の数。 */
    given: number;
    /** そのうち、AI が見出しを書いた数。 */
    written: number;
    /** 紙面に、元の題のまま出した記事の数（書き漏らした記事と、まだ渡していない記事）。 */
    untitled: number;
  };
}

import type Anthropic from '@anthropic-ai/sdk';

import { catalogOf, feedToHtml, planFeeds } from './feed-plan';
import { headlineLookup, keptPosts, readHeadlines, rememberHeadlines } from './headlines';
import { buildHistoryDigest, slugifyUrl } from './history-digest';
import {
  buildPageModel,
  parseAgentPage,
  rememberShown,
  shownDaysAgo,
  siteNamer,
  sourceSite,
  urlKey,
  type AgentPage,
  type PageSource,
} from './page-model';
import { canonicalUrl, parsePinnedUrls, type PinnedGroup } from './pinned';
import { readPinnedInfo, rememberPinnedInfo, rememberedNames } from './pinned-info';
import { BLOCKED_REASON, OUTPUT_PATH, buildKickoffMessage } from './prompt';
import { DEFAULTS, MAX_PAGES_PER_CALL } from './schemas';
import {
  DEFAULT_BLOCKED_SITES,
  isAllowedUrl,
  isBlocked,
  isPrivateAddress,
  normalizeBlockList,
} from './site-filter';
import { STORAGE_KEYS, ensureAgent, ensureEnvironment, type HomepageModel } from './setup';
import type {
  BrowserBridge,
  GetHistoryResult,
  GetPageHtmlResult,
  HomepageBuildResult,
  KVStore,
  PageRef,
  RunCallbacks,
  RunPhase,
  ScrapedPage,
} from './types';

type SessionEvent = Anthropic.Beta.Sessions.BetaManagedAgentsSessionEvent;
type CustomToolUse = Anthropic.Beta.Sessions.BetaManagedAgentsAgentCustomToolUseEvent;

/** RunCallbacks の「あれば呼ぶ」を先に済ませたもの。呼ぶ側で毎回 ?. を書かなくて済む。 */
interface Emit {
  phase(phase: RunPhase, detail?: string): void;
  text(chunk: string): void;
  log(line: string): void;
}

const MANAGED_AGENTS_BETA = 'managed-agents-2026-04-01';

/** 切れた流れを、何回までつなぎ直すか。これを超えたら、あきらめる。 */
const MAX_STREAM_RECONNECTS = 20;

/** 1回の getPageHtml で開ける数を超えた分に、結果で書く理由。 */
export const OVER_LIMIT_REASON = `読んでいない：1回に開けるのは${MAX_PAGES_PER_CALL}ページまで`;

/** どこに置いてと頼んでも、ファイルはこの下に置かれる。だから最初からここを頼む。 */
const UPLOAD_ROOT = '/mnt/session/uploads';

/**
 * 作っている最中に覚えておくもの。紙面を組み立てるときに要る（page-model.ts）。
 * 裏が眠らされて再開しても失わないように、保存場所に置く。終わったら消す。
 */
interface BuildMemo {
  sessionId: string;
  /** 履歴のサイト。よく見る順。 */
  history: string[];
  /** 読んで作業場に置いたページと、そこから号外が抜き出した記事。 */
  sources: PageSource[];
  /**
   * 必ず読むページを、AI が始める前に読み分けたもの（readPinnedFeeds）。最初の頼みごとの前に1回だけ作る。
   * 再開しても、読み直さず、置き直さない。
   */
  pinnedFeeds?: PinnedFeeds;
}

interface PinnedFeeds {
  /** 作業場に置いたフィード。最初の頼みごとに、場所を書く。AI に渡す記事が無かったフィードは、置かない。 */
  placed: PageRef[];
  /** フィードではなかった、必ず読むページ。AI が開くページ（MAX_PAGES_PER_CALL）に数える。 */
  pages: string[];
}

async function loadMemo(store: KVStore, sessionId: string): Promise<BuildMemo> {
  const saved = await store.get<BuildMemo>(STORAGE_KEYS.buildMemo);
  const usable =
    saved && typeof saved === 'object' && saved.sessionId === sessionId && Array.isArray(saved.sources) && Array.isArray(saved.history);
  return usable ? saved : { sessionId, history: [], sources: [] };
}

export interface RunOptions {
  client: Anthropic;
  bridge: BrowserBridge;
  store: KVStore;
  /**
   * 道具が決して読まないサイト。関数で渡すと、道具が呼ばれるたびに読み直す。
   * 作っている途中で一覧を保存し直しても、残りの道具に効く。
   */
  blockedSites?: string[] | (() => Promise<string[]>);
  /**
   * 必ず読むページ（設定に書いた URL）。頼み方に書き、最初にページを取るときに、頼まれた分へ足す。
   * 「読まないサイト」に入っているものは読まない。一覧が勝つ。
   */
  pinnedUrls?: string[];
  /** 枠（設定で、必ず読むページをまとめたもの）。AI には伝えない。紙面を組み立てるときにだけ使う。 */
  pinnedGroups?: PinnedGroup[];
  model?: HomepageModel;
  callbacks?: RunCallbacks;
  /** 途中でやめるための合図。 */
  signal?: AbortSignal;
  /**
   * 新しく作らずに、いまあるセッションの続きから始める（裏が途中で止まったあとなど）。
   * このとき model は見ない。セッションは、始めたときのエージェント（とモデル）のまま続く。
   */
  resumeSessionId?: string;
  now?: Date;
}

export async function runHomepageBuild(opts: RunOptions): Promise<HomepageBuildResult> {
  const { client, bridge, store, callbacks, signal } = opts;
  const emit: Emit = {
    phase: (p, d) => callbacks?.onPhase?.(p, d),
    text: (t) => callbacks?.onText?.(t),
    log: (l) => callbacks?.onLog?.(l),
  };

  emit.phase('setup');
  const [agentId, environmentId] = await Promise.all([
    ensureAgent(client, store, opts.model),
    ensureEnvironment(client, store),
  ]);
  emit.log(`agent=${agentId} environment=${environmentId}`);

  let resumed = opts.resumeSessionId;
  if (!resumed) {
    emit.phase('session-create');
    const session = await client.beta.sessions.create({
      agent: agentId,
      environment_id: environmentId,
      title: `Homepage ${(opts.now ?? new Date()).toISOString().slice(0, 10)}`,
    });
    resumed = session.id;
    // 覚えておくのは、この ID だけ。これがあれば、残りは Anthropic 側の記録から取り戻せる。
    await store.set(STORAGE_KEYS.activeSessionId, resumed);
  }
  const sessionId = resumed;
  emit.log(`session=${sessionId}`);

  // 送ったファイルの ID を覚えておく。セッションを消してもファイルは残るので、あとで別に消す。
  const uploadedFileIds: string[] = (await store.get<string[]>(STORAGE_KEYS.uploadedFileIds)) ?? [];
  const rememberUpload = async (id: string) => {
    uploadedFileIds.push(id);
    await store.set(STORAGE_KEYS.uploadedFileIds, uploadedFileIds);
  };

  let finalMessage = '';

  const memo = await loadMemo(store, sessionId);
  const saveMemo = () => store.set(STORAGE_KEYS.buildMemo, memo);

  /** いまの「読まないサイト」。呼ぶたびに読み直す。 */
  const currentBlockedSites = async () =>
    normalizeBlockList(
      (typeof opts.blockedSites === 'function' ? await opts.blockedSites() : opts.blockedSites) ??
        DEFAULT_BLOCKED_SITES,
    );

  // 必ず読むページ。中身は、下の try の中で入れる（そこで失敗しても、後片付けが走るように）。
  let pinned: string[] = [];
  // 必ず読むページを、もう頼まれた分へ足したか。足すのは、ページを頼まれた最初の1回だけ。
  let pinnedAdded = false;

  /** 道具を動かす。失敗しても投げず、「失敗した」という結果にして返す。 */
  const runTool = async (event: CustomToolUse): Promise<{ is_error?: true; text: string }> => {
    try {
      const blockedSites = await currentBlockedSites();
      let result: GetHistoryResult | GetPageHtmlResult;
      switch (event.name) {
        case 'getHistory': {
          const digest = await runGetHistory(event, bridge, emit, blockedSites);
          memo.history = digest.sites.map((site) => site.domain);
          await saveMemo();
          result = digest;
          break;
        }
        case 'getPageHtml': {
          const addPinned = !pinnedAdded;
          pinnedAdded = true;
          const read = await runGetPageHtml(event, {
            client,
            bridge,
            sessionId,
            rememberUpload,
            emit,
            blockedSites,
            // フィードは、もう作業場にある。ここで足すのは、ブラウザで開く必ず読むページだけ。
            pinned: memo.pinnedFeeds?.pages ?? pinned,
            addPinned,
          });
          memo.sources.push(...read.sources);
          await saveMemo();
          result = read.result;
          break;
        }
        default:
          throw new Error(`Unknown custom tool: ${event.name}`);
      }
      return { text: JSON.stringify(result) };
    } catch (err) {
      emit.log(`tool ${event.name} failed: ${String(err)}`);
      return { is_error: true, text: String(err) };
    }
  };

  // 道具は動かし終えたが、結果がまだ届いていないもの。道具の依頼の ID ごとに取っておく。
  // 送るのに失敗したら（作っている途中で通信が切れた）、つなぎ直したあとに同じ結果を送り直す。
  // ページを取り直さなくて済む。
  const undelivered = new Map<string, { is_error?: true; text: string }>();

  /**
   * 決まり2：道具を頼まれたら、必ず返事をする。
   * 返事が来ない agent.custom_tool_use があると、セッションは永遠に待ち続ける。
   * ここが投げるのは、結果を送れなかったときだけ。結果は、次に試すときのために取ってある。
   */
  const dispatch = async (event: CustomToolUse): Promise<void> => {
    let result = undelivered.get(event.id);
    if (!result) {
      result = await runTool(event);
      undelivered.set(event.id, result);
    }
    await client.beta.sessions.events.send(sessionId, {
      events: [
        {
          type: 'user.custom_tool_result',
          custom_tool_use_id: event.id,
          ...(result.is_error ? { is_error: true } : {}),
          content: [{ type: 'text', text: result.text }],
        },
      ],
    });
    undelivered.delete(event.id);
  };

  /** 流れてきた出来事を見て、進み具合として知らせる。 */
  const observe = (event: SessionEvent) => {
    switch (event.type) {
      case 'agent.message':
        for (const block of event.content) {
          if (block.type === 'text') {
            finalMessage += block.text;
            emit.text(block.text);
          }
        }
        break;
      case 'agent.thinking':
        emit.phase('thinking');
        break;
      case 'agent.tool_use':
        emit.phase('analyzing', event.name);
        emit.log(`sandbox:${event.name}`);
        break;
      case 'session.error':
        emit.log(`session.error: ${JSON.stringify(event)}`);
        break;
    }
  };

  try {
    // 書かれた行を、読むページに直す。「読まないサイト」に入っているものは、ここで落ちる。
    // 開く直前にも、もう一度確かめる（止める場所2）。
    pinned = parsePinnedUrls(opts.pinnedUrls ?? [], await currentBlockedSites()).urls;
    if (pinned.length) emit.log(`pinned: ${pinned.length} page(s)`);

    const seen = new Set<string>(); // 見た出来事の ID。同じ出来事を2回数えない。
    const answered = new Set<string>(); // 返事が届いた、道具の依頼の ID。
    let kickedOff = false;
    let finished = false;

    // 流れは、セッションが終わる前に閉じることがある（長い道具の最中、出来事が流れない間が多い）。
    // それは仕事の終わりではない。つなぎ直し、聞き逃した分を読み直して、続ける。
    for (let attempt = 0; !finished; attempt++) {
      if (signal?.aborted) throw new Error('aborted');
      if (attempt > MAX_STREAM_RECONNECTS) {
        throw new Error(`Lost the session stream ${MAX_STREAM_RECONNECTS} times; giving up.`);
      }
      if (attempt > 0) {
        emit.log(`stream closed before the session finished; reconnecting (${attempt})`);
        await new Promise((r) => setTimeout(r, Math.min(1000 * attempt, 5000)));
      }

      // 決まり1：何よりも先に、聞き始める。
      // 流れは、聞き始めたあとの出来事しか届けない。先に頼むと、最初の出来事を聞き逃す。
      const stream = await client.beta.sessions.events.stream(sessionId, undefined, { signal });

      // 次に、いままでの記録を全部読む。
      // 聞き始める前のすき間を埋める。再開も、つなぎ直しも、これで取りこぼしが無くなる。
      const history: SessionEvent[] = [];
      for await (const event of client.beta.sessions.events.list(sessionId)) {
        history.push(event);
      }

      for (const event of history) {
        if (event.type === 'user.custom_tool_result') answered.add(event.custom_tool_use_id);
        if (event.type === 'user.message') kickedOff = true;
      }
      // 「必ず読むページ」を足すのは、ページを頼まれた最初の1回だけ。
      // 再開のとき、その1回がもう済んでいれば（記録の中に、返事の届いた getPageHtml があれば）、もう足さない。
      // これが無いと、再開のたびに同じページを取り直して、送り直す。
      if (history.some((e) => e.type === 'agent.custom_tool_use' && e.name === 'getPageHtml' && answered.has(e.id))) {
        pinnedAdded = true;
      }
      for (const event of history) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        observe(event);
      }

      // 終わりとして数えるのは、頼んだあとの「止まった」だけ。
      // できたてのセッションは、頼む前に一度止まることがある。
      const kickoffAt = history.findIndex((e) => e.type === 'user.message');
      if (kickoffAt !== -1 && history.slice(kickoffAt).some(isTerminal)) {
        finished = true;
        break;
      }

      if (!kickedOff) {
        // 必ず読むページのうち、フィードは、AI が始める前に号外が読んで作業場に置く。1回だけ。
        if (!memo.pinnedFeeds) {
          const read = await readPinnedFeeds({
            client,
            bridge,
            store,
            sessionId,
            rememberUpload,
            emit,
            blockedSites: await currentBlockedSites(),
            pinned,
            groups: opts.pinnedGroups,
            now: opts.now ?? new Date(),
          });
          memo.pinnedFeeds = read.feeds;
          memo.sources.push(...read.sources);
          await saveMemo();
        }
        await client.beta.sessions.events.send(sessionId, {
          events: [
            {
              type: 'user.message',
              content: [
                {
                  type: 'text',
                  text: buildKickoffMessage({
                    now: opts.now ?? new Date(),
                    pinnedUrls: memo.pinnedFeeds.pages,
                    feeds: memo.pinnedFeeds.placed,
                  }),
                },
              ],
            },
          ],
        });
        kickedOff = true;
      }

      try {
        // 流れが切れたとき、返事をもらえないまま残った道具の依頼に、あらためて返事をする。
        // answered に入っているのは、結果がセッションに届いたものだけ。
        for (const event of history) {
          if (event.type === 'agent.custom_tool_use' && !answered.has(event.id)) {
            emit.log(`re-answering orphaned tool call ${event.id}`);
            await dispatch(event);
            answered.add(event.id);
          }
        }

        for await (const event of stream) {
          if (signal?.aborted) throw new Error('aborted');

          // 途中経過の出来事には id が無く、終わりの印にもならない。id を読もうとすると落ちる。
          if (event.type === 'event_start' || event.type === 'event_delta') continue;

          if (!seen.has(event.id)) {
            seen.add(event.id);
            observe(event);
            if (event.type === 'agent.custom_tool_use' && !answered.has(event.id)) {
              await dispatch(event);
              answered.add(event.id);
            }
          }

          // 終わりの確かめは、すでに見た出来事も含めて、全部の出来事でやる。
          // 2回目だからと飛ばすと、記録の方で先に届いていた「終わり」を見逃し、いつまでも終わらない。
          if (isTerminal(event)) {
            if (event.type === 'session.status_idle') emit.log(`idle: ${event.stop_reason.type}`);
            finished = true;
            break;
          }
        }
      } catch (err) {
        // 通信が切れたのは、ふつうに閉じたのと同じように、つなぎ直す。やめる合図は、つなぎ直さない。
        if (signal?.aborted) throw err;
        emit.log(`stream error: ${String(err)}`);
      }
    }

    emit.phase('writing');
    const delivered = await collectDeliverable(client, sessionId, finalMessage, emit);
    // AI が書いたのは判断だけ。URL が本当に読んだページにあるかを確かめ、日時と絵を埋め、
    // セクションに分けて並べるのは、ここ（page-model.ts）。
    const now = opts.now ?? new Date();
    const shown = await store.get<unknown>(STORAGE_KEYS.shownHistory);
    const headlines = await store.get<unknown>(STORAGE_KEYS.headlines);
    const known = await store.get<unknown>(STORAGE_KEYS.pinnedInfo);
    // 今日 AI が名前を書かなかったサイト（新しい記事が無く、AI に渡さなかったフィード）には、前に作ったときの名前を使う。
    const names = rememberedNames(readPinnedInfo(known), memo.sources);
    const { page, dropped, repeated, untitled, feeds } = buildPageModel({
      agent: delivered.page,
      sources: memo.sources,
      pinned,
      groups: opts.pinnedGroups,
      historyOrder: memo.history,
      previous: shownDaysAgo(shown, now),
      headlines: headlineLookup(readHeadlines(headlines)),
      keptPosts: keptPosts(readHeadlines(headlines)),
      names,
      now,
    });
    // フィードの記事を、AI が全部書いたか。missed が多い日が続くなら、渡す数（feed-plan.ts の上限）を下げる。
    if (feeds.given) {
      emit.log(`feed headlines: given ${feeds.given}, written ${feeds.written}, missed ${feeds.given - feeds.written}`);
    }
    // 必ず読むページ（フィードでないもの）で、AI が何件書いたか。読めた投稿の数は、mounted の行にある。
    const writtenKeys = new Set(delivered.page.items.map((item) => urlKey(item.url)));
    for (const source of memo.sources) {
      if (source.kind === 'feed' || !source.pinned) continue;
      const keys = new Set(source.items.map((item) => urlKey(item.url)));
      emit.log(`pinned page ${source.url}: written ${[...writtenKeys].filter((key) => key && keys.has(key)).length}`);
    }
    const items = page.sections.reduce((n, s) => n + s.items.length, 0);
    // repeated は、前の日までに載せた記事が出た数。untitled は、元の題のまま出した記事の数。
    emit.log(
      `page: ${page.sections.length} sections, ${items} items, top ${page.top.length}, quiz ${page.quiz.length}` +
        (repeated ? `, repeated ${repeated}` : '') +
        (untitled ? `, untitled ${untitled}` : '') +
        (dropped.length ? `, dropped ${dropped.length}` : ''),
    );
    for (const reason of [...delivered.problems, ...dropped].slice(0, 10)) emit.log(`dropped: ${reason}`);
    // 紙面が空なら、この回は失敗（呼んだ側が、前の紙面を残す）。失敗した回のことは、何も覚えない。
    // 載せた記事も、見出しも、札の名前も、前のまま。次の回は、この回が無かったのと同じ所から始まる。
    if (page.sections.length) {
      await store.set(STORAGE_KEYS.shownHistory, rememberShown(shown, page, now));
      // AI が今日書いた見出しを覚える。書き漏らした記事は覚えないので、次の回にもう一度 AI に渡る。
      await store.set(
        STORAGE_KEYS.headlines,
        rememberHeadlines(headlines, { sources: memo.sources, agent: delivered.page, now }),
      );
      // 必ず読むページの、名前と読み方を覚える。読んだページの記録（memo）は、このあと消すので、札に出す分だけを残す。
      await store.set(
        STORAGE_KEYS.pinnedInfo,
        rememberPinnedInfo(known, pinned, memo.sources, siteNamer(delivered.page, memo.sources, names)),
      );
    }
    emit.phase('done');
    return {
      page,
      sessionId,
      source: delivered.source,
      feeds: { given: feeds.given, written: feeds.written, untitled },
    };
  } finally {
    // 決まり4：最後に必ず消す。
    // やりとりの記録には、送った履歴とページの中身が全部入っている。
    // 送ったファイルは、セッションとは別に残る。両方を、成功しても失敗しても消す。
    emit.phase('cleanup');
    await Promise.allSettled(uploadedFileIds.map((id) => client.beta.files.delete(id)));
    await store.remove(STORAGE_KEYS.uploadedFileIds);
    await deleteSessionWhenSettled(client, sessionId).catch((err) =>
      emit.log(`session ${sessionId} was not deleted: ${String(err)}`),
    );
    await store.remove(STORAGE_KEYS.activeSessionId);
    await store.remove(STORAGE_KEYS.buildMemo);
  }
}

/**
 * 決まり3：「止まった」には2種類ある。
 * 道具の返事を待って止まったのか（requires_action）、仕事が終わって止まったのか。
 * 終わりとして数えるのは、後者と、セッションそのものが終了したとき。
 */
function isTerminal(event: SessionEvent): boolean {
  if (event.type === 'session.status_terminated') return true;
  return event.type === 'session.status_idle' && event.stop_reason.type !== 'requires_action';
}

// ---------------------------------------------------------------------------
// 道具の中身
// ---------------------------------------------------------------------------

async function runGetHistory(
  event: CustomToolUse,
  bridge: BrowserBridge,
  emit: Emit,
  blockedSites: string[],
): Promise<GetHistoryResult> {
  const input = event.input as { daysToAnalyze?: number; maxResults?: number };
  const daysToAnalyze = input.daysToAnalyze ?? DEFAULTS.daysToAnalyze;
  const maxResults = input.maxResults ?? DEFAULTS.maxResults;

  emit.phase('history', `${daysToAnalyze}d`);
  const { sites, totalSitesSeen } = await bridge.getHistory({ daysToAnalyze, maxResults });
  // 止める場所1：履歴を渡す前に、読ませたくないサイトを取り除く。
  const allowed = sites.filter((site) => !isBlocked(site.domain, blockedSites));
  // 数からも引く。モデルには、そのサイトがあったことさえ伝えない。
  const digest = buildHistoryDigest(allowed, {
    daysToAnalyze,
    maxResults,
    totalSitesSeen: totalSitesSeen - (sites.length - allowed.length),
  });
  emit.log(`history: ${digest.sites.length} of ${digest.totalSitesSeen} domains`);
  return digest;
}

/** 読んだものを作業場に置くのに要るもの。 */
interface PlaceContext {
  client: Anthropic;
  sessionId: string;
  rememberUpload: (id: string) => Promise<void>;
  emit: Emit;
}

/**
 * 必ず読むページを、AI が始める前に読み分ける。フィードは号外がここで読み、作業場に置く。
 *
 * どの URL がフィードかは、読んでみるまで分からない。AI が始めてから読むと、AI はフィードも
 * 開くページの数（MAX_PAGES_PER_CALL）に数えてしまい、履歴のサイトを少なく選ぶ。
 * 先に読めば、最初の頼みごとで「フィードは読んである。開くのはこのページだけ」と言える。
 *
 * 作業場に置くのは、フィードの全部ではない。号外が窓を切り、まだ見出しを書いていない記事だけを置く（feed-plan.ts）。
 * 紙面の候補（sources の items）には、窓の記事の全部を入れる。AI に渡さなかった記事も、覚えている見出しで紙面に出る。
 */
async function readPinnedFeeds(
  ctx: PlaceContext & {
    bridge: BrowserBridge;
    store: KVStore;
    blockedSites: string[];
    pinned: string[];
    groups?: PinnedGroup[];
    now: Date;
  },
): Promise<{ feeds: PinnedFeeds; sources: PageSource[] }> {
  if (ctx.pinned.length === 0) return { feeds: { placed: [], pages: [] }, sources: [] };
  const read = await ctx.bridge.readFeeds(ctx.pinned);
  // 止める場所3は、フィードも通る。窓を切る前に確かめる。送らないフィードの記事を、紙面の候補にもしない。
  const safe = keepSafePages(read.feeds, ctx.blockedSites);
  const plan = planFeeds({
    feeds: safe.pages,
    groups: ctx.groups,
    headlines: readHeadlines(await ctx.store.get<unknown>(STORAGE_KEYS.headlines)),
    now: ctx.now,
  });

  // AI に渡す記事のあるフィードだけを、作業場に置く。全部の記事に見出しがあるフィードは、置かない。
  const toPlace: ScrapedPage[] = plan.feeds
    .filter((feed) => feed.given.length > 0)
    .map((feed) => ({ url: feed.url, finalUrl: feed.finalUrl, title: feed.title, html: feedToHtml(feed), kind: 'feed' }));
  const placed = await placePages(toPlace, 'feeds', ctx, () => true);
  const onDesk = new Set(placed.refs.map((ref) => ref.url));

  const sources: PageSource[] = plan.feeds.map((feed) => ({
    url: feed.url,
    site: sourceSite(feed.url, feed.finalUrl),
    title: feed.title,
    kind: 'feed',
    pinned: true,
    items: catalogOf(feed.window),
    // 置けなかったフィードの記事は、渡していない。書き漏らしに数えない。
    given: onDesk.has(feed.url)
      ? feed.given.map((item) => urlKey(item.link)).filter((key): key is string => Boolean(key))
      : [],
  }));

  // 読めなかったフィードは、記録にだけ出す。AI には、置けたものだけを伝える。
  for (const f of [...read.failed, ...safe.blocked, ...placed.failures]) ctx.emit.log(`feed not read: ${f.url} (${f.reason})`);
  const { counts } = plan;
  if (plan.feeds.length) {
    // 置けなかったフィードの記事は、渡した数に入れない。次の回を待つ分に数える。
    const given = sources.reduce((n, source) => n + (source.given?.length ?? 0), 0);
    // window は紙面の候補。given は AI に渡した分。remembered は見出しを覚えている分。waiting は次の回に回した分。
    ctx.emit.log(
      `feed articles: window ${counts.window} in ${plan.feeds.length} feed(s), given ${given}, remembered ${counts.remembered}, waiting ${counts.window - counts.remembered - given}`,
    );
  }
  ctx.emit.log(`feeds: ${placed.refs.length} placed before the agent starts, ${read.rest.length} pinned page(s) left for the browser`);
  return { feeds: { placed: placed.refs, pages: read.rest }, sources };
}

async function runGetPageHtml(
  event: CustomToolUse,
  ctx: PlaceContext & {
    bridge: BrowserBridge;
    blockedSites: string[];
    /** ブラウザで開く、必ず読むページ（フィードは、もう作業場にある）。 */
    pinned: string[];
    /** 必ず読むページを、頼まれた分へ足すか。最初の1回だけ足す。 */
    addPinned: boolean;
  },
): Promise<{ result: GetPageHtmlResult; sources: PageSource[] }> {
  const input = event.input as { urls: string[]; loadDelayMs?: number };

  // 必ず読むページを、頼まれた分の前に足す。エージェントが書き忘れても、読む。
  // 設定の名前が「必ず読む」なので、頼み方の文（お願い）だけにせず、ここで守る。
  const asked = new Set(input.urls.map(canonicalUrl));
  const added = ctx.addPinned ? ctx.pinned.filter((url) => !asked.has(canonicalUrl(url))) : [];
  if (added.length) ctx.emit.log(`pinned: added ${added.length} page(s) the agent did not ask for`);
  const requested = [...added, ...input.urls];
  ctx.emit.phase('scraping', `${requested.length} pages`);

  // 止める場所2：ページを開く前に、読ませたくない URL を断る。
  // 見るのは、ブラウザが実際に開く URL。形のおかしい URL は、ログイン済みのブラウザに渡さない。
  const allowed: string[] = [];
  const blocked: GetPageHtmlResult['failed'] = [];
  // 1回に開く数の上限は、ここでも守る。足した分だけ、エージェントが頼んだ後ろの方が外れる。
  const overLimit: GetPageHtmlResult['failed'] = [];
  for (const url of requested) {
    if (!isAllowedUrl(url, ctx.blockedSites)) {
      blocked.push({ url, reason: BLOCKED_REASON });
    } else if (allowed.length >= MAX_PAGES_PER_CALL) {
      overLimit.push({ url, reason: OVER_LIMIT_REASON });
    } else {
      allowed.push(url);
    }
  }

  // どれが必ず読むページかを、ブラウザの側に教える。エージェントが書いた形（末尾の / など）でも見分ける。
  // 読み方（見える所で開くか）は、ブラウザの側が決める。agent-core は窓を知らない。
  const pinnedKeys = new Set(ctx.pinned.map(canonicalUrl));

  // 1つも残らなければ、ブラウザに頼まない。取るためのウィンドウも開かない。
  const { pages: loaded, failed } = allowed.length
    ? await ctx.bridge.getPageHtml({
        urls: allowed,
        loadDelayMs: input.loadDelayMs ?? DEFAULTS.loadDelayMs,
        pinned: allowed.filter((url) => pinnedKeys.has(canonicalUrl(url))),
      })
    : { pages: [], failed: [] };

  const safe = keepSafePages(loaded, ctx.blockedSites);
  blocked.push(...safe.blocked);
  if (blocked.length) ctx.emit.log(`blocked: ${blocked.length} url(s)`);

  const placed = await placePages(safe.pages, 'pages', ctx, (url) => pinnedKeys.has(canonicalUrl(url)));
  const refs = placed.refs;
  const mountFailures = [...blocked, ...overLimit, ...failed, ...placed.failures];

  if (refs.length === 0 && mountFailures.length > 0 && blocked.length === 0) {
    throw new Error(
      `ページを1つも作業場に置けなかった。読めなかったもの：${mountFailures
        .map((f) => `${f.url}（${f.reason}）`)
        .join('、')}`,
    );
  }

  return { result: { pages: refs, failed: mountFailures }, sources: placed.sources };
}

/**
 * 止める場所3：ページを送る前に、もう一度確かめる。フィードも同じ。
 * 転送されて読ませたくないサイトに着くことがある。外向きに見える名前（fritz.box や社内の名前）が、
 * 内側のアドレスを指していることもある。読んだ中身は、送る前にここで捨てる。
 */
function keepSafePages<T extends { url: string; finalUrl?: string; ip?: string }>(
  loaded: T[],
  blockedSites: string[],
): { pages: T[]; blocked: GetPageHtmlResult['failed'] } {
  const blocked: GetPageHtmlResult['failed'] = [];
  const pages = loaded.filter((page) => {
    const urlAllowed = !page.finalUrl || isAllowedUrl(page.finalUrl, blockedSites);
    if (urlAllowed && !(page.ip && isPrivateAddress(page.ip))) return true;
    blocked.push({ url: page.url, reason: BLOCKED_REASON });
    return false;
  });
  return { pages, blocked };
}

/**
 * 読んだものを Anthropic 側にファイルとして送り、作業場に置く。紙面を組み立てるときの相手（sources）も作る。
 * folder は作業場の中の置き場（ページは pages、フィードは feeds）。置けなかったものは failures に入る。
 * フィードの sources は、呼んだ側（readPinnedFeeds）が作る。置かなかったフィードの記事も、紙面の候補だから。
 */
async function placePages(
  pages: ScrapedPage[],
  folder: 'pages' | 'feeds',
  ctx: PlaceContext,
  isPinned: (url: string) => boolean,
): Promise<{ refs: PageRef[]; sources: PageSource[]; failures: GetPageHtmlResult['failed'] }> {
  const refs: PageRef[] = [];
  const sources: PageSource[] = [];
  const failures: GetPageHtmlResult['failed'] = [];

  for (const page of pages) {
    try {
      const filename = `${slugifyUrl(page.url)}_${refs.length}.html`;
      // まず、ページを Anthropic 側にファイルとして送る。
      const upload = await ctx.client.beta.files.upload({
        file: new File([page.html], filename, { type: 'text/html' }),
      });
      await ctx.rememberUpload(upload.id);

      // 次に、そのファイルを作業場に置く。セッションが止まっている間に置く
      // （ページなら道具の返事を待っている最中、フィードなら最初の頼みごとの前）。
      const resource = await ctx.client.beta.sessions.resources.add(ctx.sessionId, {
        type: 'file',
        file_id: upload.id,
        mount_path: `${UPLOAD_ROOT}/${folder}/${filename}`,
      });

      // 投稿（article）の数。フィードでは、AI に渡した記事の数。
      const posts = page.html.match(/<article[\s>]/g)?.length ?? 0;
      refs.push({
        url: page.url,
        title: page.title,
        // 頼んだ場所ではなく、返ってきた場所を伝える。
        // 違う場所を伝えると、モデルは無いファイルを探し続ける。
        mountPath: resource.mount_path,
        bytes: page.html.length,
        // フィードを読んだものだと、エージェントに伝える。読み方の決まりが違う（指示文の「フィードの記事」）。
        // 記事の数も伝える。AI は、その全部に見出しを書く。
        ...(page.kind === 'feed' ? { kind: 'feed' as const, articles: posts } : {}),
      });
      // 紙面を組み立てるときに、AI が写した URL を突き合わせる相手。
      sources.push({
        url: page.url,
        site: sourceSite(page.url, page.finalUrl),
        title: page.title,
        ...(page.kind === 'feed' ? { kind: 'feed' as const } : {}),
        pinned: isPinned(page.url),
        items: page.items ?? [],
      });
      // 記録にも出す。タイムラインやフィードから何件取れたかを、人が確かめるため。
      const count = page.kind === 'feed' ? `, feed, ${posts} items` : posts ? `, ${posts} posts` : '';
      ctx.emit.log(`mounted ${page.url} -> ${resource.mount_path} (${page.html.length}b${count})`);
    } catch (err) {
      failures.push({ url: page.url, reason: `作業場に置けなかった：${String(err)}` });
    }
  }
  return { refs, sources, failures };
}

// ---------------------------------------------------------------------------
// できたページを受け取る
// ---------------------------------------------------------------------------

async function collectDeliverable(
  client: Anthropic,
  sessionId: string,
  finalMessage: string,
  emit: Emit,
): Promise<{ page: AgentPage; problems: string[]; source: HomepageBuildResult['source'] }> {
  let unreadable = '';
  // 「止まった」の知らせから、書かれたファイルが一覧に出るまで、少し間がある。
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      for await (const file of client.beta.files.list({
        scope_id: sessionId,
        betas: [MANAGED_AGENTS_BETA],
      })) {
        if (!file.filename.endsWith('.json')) continue;
        const response = await client.beta.files.download(file.id);
        const text = await response.text();
        const parsed = parseAgentPage(text);
        if (parsed) {
          emit.log(`deliverable from session output: ${file.filename} (${text.length}b, ${parsed.page.items.length} items)`);
          return { ...parsed, source: 'session-output' };
        }
        unreadable = file.filename;
      }
    } catch (err) {
      emit.log(`files.list attempt ${attempt + 1} failed: ${String(err)}`);
    }
    if (unreadable) break; // ファイルはあるが読めない。待っても変わらない。
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }

  // 予備の道：モデルは、ファイルを書く代わりに（または書いたうえで）、
  // 返事の中に JSON を書くことがある。全部失敗にするよりはよい。
  const fromMessage = parseAgentPage(finalMessage);
  if (fromMessage) {
    emit.log('deliverable recovered from the final message');
    return { ...fromMessage, source: 'message-fence' };
  }

  throw new Error(
    unreadable
      ? `エージェントが書いた ${unreadable} が、紙面の形（JSON）として読めなかった。`
      : `エージェントが紙面を書かなかった。${OUTPUT_PATH} にあるはずだった。最後の返事：${finalMessage.slice(0, 400)}`,
  );
}

// ---------------------------------------------------------------------------
// 後片付け
// ---------------------------------------------------------------------------

/**
 * 動いている最中のセッションは消せない。
 * ふつうに終わったあとなら、「止まった」の知らせと、問い合わせて見える状態との、短いずれだけ。
 * 失敗したあとは、エージェントがまだ動いている。だから止めてから、落ち着くのを待つ。
 */
const SETTLE_POLLS_BEFORE_INTERRUPT = 10;
const INTERRUPT_DEADLINE_MS = 60_000;

async function deleteSessionWhenSettled(client: Anthropic, sessionId: string): Promise<void> {
  const deadline = Date.now() + INTERRUPT_DEADLINE_MS;
  let interrupted = false;
  for (let attempt = 0; Date.now() < deadline; attempt++) {
    const session = await client.beta.sessions.retrieve(sessionId);
    if (session.status !== 'running') break;
    if (!interrupted && attempt >= SETTLE_POLLS_BEFORE_INTERRUPT) {
      await client.beta.sessions.events.send(sessionId, { events: [{ type: 'user.interrupt' }] });
      interrupted = true;
    }
    await new Promise((r) => setTimeout(r, interrupted ? 1000 : 200));
  }
  await client.beta.sessions.delete(sessionId);
}

// ---------------------------------------------------------------------------
// 取り残されたものの片付け（API キーを入れ替えるとき）
// ---------------------------------------------------------------------------

export interface Leftovers {
  /** 途中で止まったままのセッション。 */
  sessionId?: string;
  /** 送ったまま消していないページのファイル。 */
  fileIds: string[];
}

/**
 * 前の仕事が残したセッションとファイルを消す。決まり4の、あと始末。
 *
 * 渡す client は、それを作ったときのキーのもの。別のキーからは見えないので消せない。
 * 覚えている ID には触らない。忘れるのは、呼ぶ側の仕事。
 * （この関数が遅れて終わっても、そのあいだに始まった新しい仕事の ID を消さないため。）
 *
 * 消せなかったものを、理由と一緒に返す。全部消せたら、空。
 */
export async function deleteLeftovers(client: Anthropic, leftovers: Leftovers): Promise<string[]> {
  const failed: string[] = [];
  const attempt = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      // 404 は「もう無い」。消したかったものが無いのだから、成功と同じ。
      if ((err as { status?: number }).status === 404) return;
      failed.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  await Promise.all(
    leftovers.fileIds.map((id) => attempt(`file ${id}`, () => client.beta.files.delete(id))),
  );
  const { sessionId } = leftovers;
  if (sessionId) {
    await attempt(`session ${sessionId}`, () => deleteSessionWhenSettled(client, sessionId));
  }
  return failed;
}

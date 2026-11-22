import type Anthropic from '@anthropic-ai/sdk';

import { buildHistoryDigest, slugifyUrl } from './history-digest';
import { contractViolations } from './page-contract';
import { canonicalUrl, parsePinnedUrls } from './pinned';
import { OUTPUT_PATH, buildKickoffMessage } from './prompt';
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

/** どこに置いてと頼んでも、ファイルはこの下に置かれる。だから最初からここを頼む。 */
const UPLOAD_ROOT = '/mnt/session/uploads';

export interface RunOptions {
  client: Anthropic;
  bridge: BrowserBridge;
  store: KVStore;
  userSystemPrompt?: string;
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

  /** いまの「読まないサイト」。呼ぶたびに読み直す。 */
  const currentBlockedSites = async () =>
    normalizeBlockList(
      (typeof opts.blockedSites === 'function' ? await opts.blockedSites() : opts.blockedSites) ??
        DEFAULT_BLOCKED_SITES,
    );

  // 必ず読むページのうち、まだ開いていないもの。最初にページを取るとき、頼まれた分へ足して、空にする。
  // 中身は、下の try の中で入れる（そこで失敗しても、後片付けが走るように）。
  let pinnedPending: string[] = [];
  // 必ず読むページの全部。ページを取るたびに、どれが必ず読むページかを、ブラウザの側に教えるのに使う。
  let pinnedAll: string[] = [];
  const takePinned = () => {
    const urls = pinnedPending;
    pinnedPending = [];
    return urls;
  };

  /** 道具を動かす。失敗しても投げず、「失敗した」という結果にして返す。 */
  const runTool = async (event: CustomToolUse): Promise<{ is_error?: true; text: string }> => {
    try {
      const blockedSites = await currentBlockedSites();
      let result: GetHistoryResult | GetPageHtmlResult;
      switch (event.name) {
        case 'getHistory':
          result = await runGetHistory(event, bridge, emit, blockedSites);
          break;
        case 'getPageHtml':
          result = await runGetPageHtml(event, {
            client,
            bridge,
            sessionId,
            rememberUpload,
            emit,
            blockedSites,
            takePinned,
            pinned: pinnedAll,
          });
          break;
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
    const pinned = parsePinnedUrls(opts.pinnedUrls ?? [], await currentBlockedSites()).urls;
    pinnedPending = [...pinned];
    pinnedAll = pinned;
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
        pinnedPending = [];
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
        await client.beta.sessions.events.send(sessionId, {
          events: [
            {
              type: 'user.message',
              content: [
                {
                  type: 'text',
                  text: buildKickoffMessage({
                    now: opts.now ?? new Date(),
                    userSystemPrompt: opts.userSystemPrompt,
                    pinnedUrls: pinned,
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
    const code = await collectDeliverable(client, sessionId, finalMessage, emit);
    // 指示文は、お願いでしかない。できたページが「出来上がりの決まり」を破っていたら、記録に残す。
    // 止めはしない。破っていても表示はできるし、sandbox の壁は、決まりを守るかどうかに頼っていない。
    const broken = contractViolations(code.code);
    emit.log(broken.length ? `contract: ${broken.length} broken — ${broken.join(' / ')}` : 'contract: ok');
    emit.phase('done');
    return { code: code.code, sessionId, source: code.source };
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

async function runGetPageHtml(
  event: CustomToolUse,
  ctx: {
    client: Anthropic;
    bridge: BrowserBridge;
    sessionId: string;
    rememberUpload: (id: string) => Promise<void>;
    emit: Emit;
    blockedSites: string[];
    /** 必ず読むページのうち、まだ開いていないもの。呼ぶと、空になる。 */
    takePinned: () => string[];
    /** 必ず読むページの全部。 */
    pinned: string[];
  },
): Promise<GetPageHtmlResult> {
  const input = event.input as { urls: string[]; loadDelayMs?: number };

  // 必ず読むページを、頼まれた分の前に足す。エージェントが書き忘れても、読む。
  // 設定の名前が「必ず読む」なので、頼み方の文（お願い）だけにせず、ここで守る。
  const asked = new Set(input.urls.map(canonicalUrl));
  const added = ctx.takePinned().filter((url) => !asked.has(canonicalUrl(url)));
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
      blocked.push({ url, reason: "blocked by the user's settings" });
    } else if (allowed.length >= MAX_PAGES_PER_CALL) {
      overLimit.push({ url, reason: `not loaded: one call opens at most ${MAX_PAGES_PER_CALL} pages` });
    } else {
      allowed.push(url);
    }
  }

  // どれが必ず読むページかを、ブラウザの側に教える。エージェントが書いた形（末尾の / など）でも見分ける。
  // 読み方（RSS なら直接、そうでなければ見える所で）は、ブラウザの側が決める。agent-core は窓を知らない。
  const pinnedKeys = new Set(ctx.pinned.map(canonicalUrl));

  // 1つも残らなければ、ブラウザに頼まない。取るためのウィンドウも開かない。
  const { pages: loaded, failed } = allowed.length
    ? await ctx.bridge.getPageHtml({
        urls: allowed,
        loadDelayMs: input.loadDelayMs ?? DEFAULTS.loadDelayMs,
        pinned: allowed.filter((url) => pinnedKeys.has(canonicalUrl(url))),
      })
    : { pages: [], failed: [] };

  // 止める場所3：ページを送る前に、もう一度確かめる。
  // 転送されて読ませたくないサイトに着くことがある。外向きに見える名前（fritz.box や社内の名前）が、
  // 内側のアドレスを指していることもある。読んだ中身は、送る前にここで捨てる。
  const pages = loaded.filter((page) => {
    const urlAllowed = !page.finalUrl || isAllowedUrl(page.finalUrl, ctx.blockedSites);
    if (urlAllowed && !(page.ip && isPrivateAddress(page.ip))) return true;
    blocked.push({ url: page.url, reason: "blocked by the user's settings" });
    return false;
  });
  if (blocked.length) ctx.emit.log(`blocked: ${blocked.length} url(s)`);

  const refs: PageRef[] = [];
  const mountFailures = [...blocked, ...overLimit, ...failed];

  for (const page of pages) {
    try {
      const filename = `${slugifyUrl(page.url)}_${refs.length}.html`;
      // まず、ページを Anthropic 側にファイルとして送る。
      const upload = await ctx.client.beta.files.upload({
        file: new File([page.html], filename, { type: 'text/html' }),
      });
      await ctx.rememberUpload(upload.id);

      // 次に、そのファイルを作業場に置く。
      // セッションは、まさにこの返事を待って止まっている最中。その間に置く。
      const resource = await ctx.client.beta.sessions.resources.add(ctx.sessionId, {
        type: 'file',
        file_id: upload.id,
        mount_path: `${UPLOAD_ROOT}/pages/${filename}`,
      });

      refs.push({
        url: page.url,
        title: page.title,
        // 頼んだ場所ではなく、返ってきた場所を伝える。
        // 違う場所を伝えると、モデルは無いファイルを探し続ける。
        mountPath: resource.mount_path,
        bytes: page.html.length,
        // RSS を読んだものだと、エージェントに伝える。読み方の決まりが違う（指示文の「Articles from a feed」）。
        ...(page.kind === 'feed' ? { kind: 'feed' as const } : {}),
      });
      // 投稿（article）の数も記録に出す。タイムラインや RSS から何件取れたかを、人が確かめるため。
      const posts = page.html.match(/<article[\s>]/g)?.length ?? 0;
      const count = page.kind === 'feed' ? `, feed, ${posts} items` : posts ? `, ${posts} posts` : '';
      ctx.emit.log(`mounted ${page.url} -> ${resource.mount_path} (${page.html.length}b${count})`);
    } catch (err) {
      mountFailures.push({ url: page.url, reason: `mount failed: ${String(err)}` });
    }
  }

  if (refs.length === 0 && mountFailures.length > 0 && blocked.length === 0) {
    throw new Error(
      `No pages could be mounted. Failures: ${mountFailures
        .map((f) => `${f.url} (${f.reason})`)
        .join('; ')}`,
    );
  }

  return { pages: refs, failed: mountFailures };
}

// ---------------------------------------------------------------------------
// できたページを受け取る
// ---------------------------------------------------------------------------

const CODE_FENCE = /```(?:tsx|jsx|ts|js|typescript|javascript)?\s*\n([\s\S]*?)```/;

/** モデルがファイルの中身を ```tsx で囲んでいたら、外す。 */
function stripFence(text: string): string {
  const fenced = text.match(CODE_FENCE);
  return (fenced?.[1] ?? text).trim();
}

async function collectDeliverable(
  client: Anthropic,
  sessionId: string,
  finalMessage: string,
  emit: Emit,
): Promise<{ code: string; source: HomepageBuildResult['source'] }> {
  // 「止まった」の知らせから、書かれたファイルが一覧に出るまで、少し間がある。
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      for await (const file of client.beta.files.list({
        scope_id: sessionId,
        betas: [MANAGED_AGENTS_BETA],
      })) {
        if (!/\.(tsx|jsx|ts|js)$/.test(file.filename)) continue;
        const response = await client.beta.files.download(file.id);
        const text = await response.text();
        if (text.trim()) {
          emit.log(`deliverable from session output: ${file.filename} (${text.length}b)`);
          return { code: stripFence(text), source: 'session-output' };
        }
      }
    } catch (err) {
      emit.log(`files.list attempt ${attempt + 1} failed: ${String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }

  // 予備の道：モデルは、ファイルを書く代わりに（または書いたうえで）、
  // 返事の中にコードを書くことがある。全部失敗にするよりはよい。
  const fenced = finalMessage.match(CODE_FENCE)?.[1];
  if (fenced?.includes('PersonalizedHomepage')) {
    emit.log('deliverable recovered from message fence');
    return { code: fenced.trim(), source: 'message-fence' };
  }

  throw new Error(
    `Agent produced no homepage. Expected a file at ${OUTPUT_PATH}. ` +
      `Final message: ${finalMessage.slice(0, 400)}`,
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

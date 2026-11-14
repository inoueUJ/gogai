import type Anthropic from '@anthropic-ai/sdk';

import { buildHistoryDigest } from './history-digest';
import { buildKickoffMessage } from './prompt';
import { DEFAULTS } from './schemas';
import { STORAGE_KEYS, ensureAgent, ensureEnvironment, type HomepageModel } from './setup';
import type { BrowserBridge, GetHistoryResult, KVStore, RunCallbacks, RunPhase } from './types';

type SessionEvent = Anthropic.Beta.Sessions.BetaManagedAgentsSessionEvent;
type CustomToolUse = Anthropic.Beta.Sessions.BetaManagedAgentsAgentCustomToolUseEvent;

/** RunCallbacks の「あれば呼ぶ」を先に済ませたもの。呼ぶ側で毎回 ?. を書かなくて済む。 */
interface Emit {
  phase(phase: RunPhase, detail?: string): void;
  text(chunk: string): void;
  log(line: string): void;
}

export interface RunOptions {
  client: Anthropic;
  bridge: BrowserBridge;
  store: KVStore;
  userSystemPrompt?: string;
  model?: HomepageModel;
  callbacks?: RunCallbacks;
  now?: Date;
}

/**
 * 足場：5c の時点では、ページを書く所まで行かない。
 * 5d で、できたページの中身を返すようにする。
 */
export interface RunResult {
  sessionId: string;
  finalMessage: string;
}

export async function runHomepageBuild(opts: RunOptions): Promise<RunResult> {
  const { client, bridge, store, callbacks } = opts;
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

  emit.phase('session-create');
  const session = await client.beta.sessions.create({
    agent: agentId,
    environment_id: environmentId,
    title: `Homepage ${(opts.now ?? new Date()).toISOString().slice(0, 10)}`,
  });
  const sessionId = session.id;
  await store.set(STORAGE_KEYS.activeSessionId, sessionId);
  emit.log(`session=${sessionId}`);

  let finalMessage = '';

  /** 道具を動かす。失敗しても投げず、「失敗した」という結果にして返す。 */
  const runTool = async (event: CustomToolUse): Promise<{ is_error?: true; text: string }> => {
    try {
      let result: GetHistoryResult;
      switch (event.name) {
        case 'getHistory':
          result = await runGetHistory(event, bridge, emit);
          break;
        case 'getPageHtml':
          // 足場：5d で作る。
          throw new Error('getPageHtml is not implemented yet in this build.');
        default:
          throw new Error(`Unknown custom tool: ${event.name}`);
      }
      return { text: JSON.stringify(result) };
    } catch (err) {
      emit.log(`tool ${event.name} failed: ${String(err)}`);
      return { is_error: true, text: String(err) };
    }
  };

  /**
   * 決まり2：道具を頼まれたら、必ず返事をする。
   * 返事が来ない agent.custom_tool_use があると、セッションは永遠に待ち続ける。
   */
  const dispatch = async (event: CustomToolUse): Promise<void> => {
    const result = await runTool(event);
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
    // 決まり1：聞き始めてから、頼む。
    // 流れは、聞き始めたあとの出来事しか届けない。先に頼むと、最初の出来事を聞き逃す。
    const stream = await client.beta.sessions.events.stream(sessionId);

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
              }),
            },
          ],
        },
      ],
    });

    // できたてのセッションは、頼む前に一度「止まった」と知らせることがある。
    // 動き始めたのを見てからの「止まった」だけを、終わりとして数える。
    let started = false;

    for await (const event of stream) {
      // 途中経過の出来事には id が無く、終わりの印にもならない。
      if (event.type === 'event_start' || event.type === 'event_delta') continue;

      if (event.type === 'session.status_running' || event.type.startsWith('agent.')) started = true;

      observe(event);
      if (event.type === 'agent.custom_tool_use') await dispatch(event);

      if (event.type === 'session.status_terminated' || (started && isTerminal(event))) {
        if (event.type === 'session.status_idle') emit.log(`idle: ${event.stop_reason.type}`);
        break;
      }
    }

    emit.phase('done');
    return { sessionId, finalMessage };
  } finally {
    // 決まり4：最後に必ず消す。
    // やりとりの記録には、送った履歴が全部入っている。成功しても失敗しても消す。
    emit.phase('cleanup');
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
): Promise<GetHistoryResult> {
  const input = event.input as { daysToAnalyze?: number; maxResults?: number };
  const daysToAnalyze = input.daysToAnalyze ?? DEFAULTS.daysToAnalyze;
  const maxResults = input.maxResults ?? DEFAULTS.maxResults;

  emit.phase('history', `${daysToAnalyze}d`);
  const { sites, totalSitesSeen } = await bridge.getHistory({ daysToAnalyze, maxResults });
  const digest = buildHistoryDigest(sites, { daysToAnalyze, maxResults, totalSitesSeen });
  emit.log(`history: ${digest.sites.length} of ${digest.totalSitesSeen} domains`);
  return digest;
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

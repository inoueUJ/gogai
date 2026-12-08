import Anthropic from '@anthropic-ai/sdk';

import { deleteLeftovers, runHomepageBuild, type RunPhase } from '@gogai/agent-core';

import { shouldAutoRebuild } from './auto-rebuild';
import { browserBridge } from './browser-bridge';
import {
  INITIAL_BUILD_STATE,
  LOG_RETENTION,
  stepForPhase,
  type BuildMsg,
  type BuildState,
  type PageMsg,
  type ReplaceKeyResult,
} from './protocol';
import {
  KEYS,
  extensionStore,
  loadHomepage,
  loadSettings,
  saveHomepage,
  saveSetting,
} from './storage';

type Port = Parameters<Parameters<typeof browser.runtime.onConnect.addListener>[0]>[0];

/**
 * 作っている間、この間隔で Chrome の軽い機能を1回呼ぶ。
 * service worker は、何もしない時間が30秒ほど続くと眠らされる。呼ぶたびに、その時間が0に戻る。
 * 1分おきの目覚ましは、それより遅い保険。思いがけず止まったあとに、再開させる。
 */
const KEEPALIVE_INTERVAL_MS = 20_000;

/** 様子の保存は、間をあける。文章が1文字出るたびに保存すると、chrome.storage があふれる。 */
const SNAPSHOT_THROTTLE_MS = 2_000;
/** あとから開いたタブに、文章の全部は要らない。動いているとわかる分だけでよい。 */
const NARRATION_STORAGE_CAP = 2_000;

/** 新しいキーを確かめる呼び出しを、待つ長さ。 */
const KEY_CHECK_TIMEOUT_MS = 15_000;
/** 前のキーでの片付けを、待つ長さ。過ぎたら「消せなかった」として先に進む。 */
const LEFTOVER_CLEANUP_BUDGET_MS = 30_000;

/**
 * ただ1つの「作る仕事」の持ち主。
 * runHomepageBuild を service worker の中で動かし、いまの様子を持ち、
 * 同時に1つしか走らないようにし、つながっているタブ全部に進み具合を知らせ、
 * 様子の写しを間をあけて保存し、起きたときにやりかけがあれば再開する。
 *
 * service worker は1つのプロフィールに1つなので、この持ち主も1つ。
 */
export class BuildManager {
  private state: BuildState = { ...INITIAL_BUILD_STATE };
  private readonly ports = new Set<Port>();
  private controller: AbortController | null = null;
  private running = false;
  /** いまの仕事が、片付けまで終わったら果たされる約束。作っていなければ null。 */
  private settled: Promise<void> | null = null;
  /** API キーを入れ替えている最中。この間は、新しい仕事を始めない。 */
  private replacing = false;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private lastSnapshotAt = 0;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;

  // ---- タブとの線 ----------------------------------------------------------

  attach(port: Port) {
    this.ports.add(port);
    port.onMessage.addListener((raw: unknown) => this.onPageMessage(port, raw as PageMsg));
    port.onDisconnect.addListener(() => this.ports.delete(port));
  }

  private onPageMessage(port: Port, msg: PageMsg) {
    switch (msg.kind) {
      case 'subscribe':
        this.send(port, { kind: 'snapshot', state: this.state });
        break;
      case 'startBuild':
        void this.startBuild({ resume: msg.resume });
        break;
      case 'cancel':
        this.cancel();
        break;
    }
  }

  private send(port: Port, msg: BuildMsg) {
    try {
      port.postMessage(msg);
    } catch {
      // 確かめてから送るまでの間に、タブが消えた。その線は捨てる。
      this.ports.delete(port);
    }
  }

  private broadcast(msg: BuildMsg) {
    for (const port of [...this.ports]) this.send(port, msg);
  }

  // ---- 目覚まし ------------------------------------------------------------

  /**
   * 裏が起きたときと、目覚ましが鳴るたびに呼ばれる。
   * やりかけのセッションがあれば、つなぎ直して続ける（orchestrator が記録を読み直し、
   * 返事をもらえなかった道具に返事をするので、取りこぼしが無い）。
   * 無ければ、朝の自動作成をするかを考える。
   * 「作っている」の印が、これらが重なって走るのを防ぐ。
   */
  async tick() {
    if (this.replacing) return;
    if (this.running) {
      // 作っている最中だが、裏はいま起きたばかりかもしれない。起こし続ける仕組みが動いているようにする。
      this.startKeepalive();
      return;
    }

    const sessionId = await extensionStore.get<string>(KEYS.activeSessionId);
    if (sessionId) {
      void this.startBuild({ resume: true });
      return;
    }

    await this.maybeAutoRebuild();
  }

  /** 今日最初の新しいタブを開いたとき、もう今日のページが出ているようにするか。 */
  private async maybeAutoRebuild() {
    const [settings, homepage, lastAttempt] = await Promise.all([
      loadSettings(),
      loadHomepage(),
      extensionStore.get<string>(KEYS.lastAutoBuildAttempt),
    ]);
    const now = new Date();

    if (
      !shouldAutoRebuild({
        enabled: settings.autoRebuild,
        hasApiKey: Boolean(settings.apiKey),
        isRunning: this.running,
        lastBuildTimestamp: homepage?.timestamp,
        lastAutoAttemptTimestamp: lastAttempt,
        now,
      })
    ) {
      return;
    }

    // 作り始める前に、試した時刻を記録する。
    // 次に起きたとき（または、やめた・失敗したあと）に、今朝もう一度始めないようにする。
    await extensionStore.set(KEYS.lastAutoBuildAttempt, now.toISOString());
    void this.startBuild({ resume: false });
  }

  // ---- 作る ----------------------------------------------------------------

  async startBuild(opts: { resume?: boolean } = {}) {
    if (this.replacing) {
      console.log('[BuildManager] startBuild は無視した。API キーを入れ替えている最中');
      return;
    }
    if (this.running) {
      console.log('[BuildManager] startBuild は無視した。もう作っている最中');
      return; // 同時に走るのは1つだけ。2つ目の「作り始めて」は、いまの様子を見るだけになる。
    }

    // 最初の await より前に、「作っている」の印を立てる。
    // 裏が起きた瞬間、tick() は何か所からも同時に呼ばれる（一番上、立ち上げ、入れ直し、目覚まし）。
    // 印を立てるのが loadSettings のあとだと、それぞれが自分のセッションを始めてしまう。
    this.running = true;
    this.controller = new AbortController();
    let markSettled!: () => void;
    this.settled = new Promise<void>((resolve) => (markSettled = resolve));

    try {
      const { apiKey, pinnedUrls, pinnedGroups, model } = await loadSettings();
      if (!apiKey) {
        console.warn('[BuildManager] startBuild をやめた。保存された API キーが無い');
        const message = 'Anthropic の API キーが見つからない。キーを入れてから、もう一度。';
        this.state = { ...INITIAL_BUILD_STATE, phase: 'error', error: message };
        this.broadcast({ kind: 'error', message });
        return;
      }

      this.state = { ...INITIAL_BUILD_STATE, running: true, phase: 'setup' };
      this.broadcast({ kind: 'snapshot', state: this.state });
      this.startKeepalive();
      console.log('[BuildManager] 作り始めた', { resume: Boolean(opts.resume) });

      // dangerouslyAllowBrowser：SDK は、ブラウザで動くとキーが他人に見える事故を心配して止める。
      // gogai では、キーの持ち主と使う人が同じなので、その事故は起きない。隠すためのサーバーも無い。
      const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

      const resumeSessionId = opts.resume
        ? await extensionStore.get<string>(KEYS.activeSessionId)
        : undefined;

      const result = await runHomepageBuild({
        client,
        bridge: browserBridge,
        store: extensionStore,
        // 関数で渡す。道具が呼ばれるたびに読み直すので、作っている途中で保存した一覧も効く。
        blockedSites: async () => (await loadSettings()).blockedSites,
        // こちらは、始めるときに読んだ分で固定する。頼み方に書いた分と、道具が足す分を同じにするため。
        // 落ちて再開するときは、そのときの設定を読み直す。もう足し終えていれば、orchestrator は足さない。
        pinnedUrls,
        pinnedGroups,
        model,
        resumeSessionId,
        signal: this.controller.signal,
        callbacks: {
          onPhase: (phase, detail) => this.onPhase(phase, detail),
          onText: (chunk) => this.onText(chunk),
          onLog: (line) => this.onLog(line),
        },
      });

      // 紙面が空で返ってきたら、失敗にする。前の紙面を、上書きしない。
      // 空で返るのは、載せられる記事が1つも無いときと、AI がフィードの記事に見出しを1件も書かなかったとき（page-model.ts）。
      if (result.page.sections.length === 0) {
        throw new Error(
          '紙面を作れなかった。載せられる記事が1つも無いか、AI がフィードの記事に見出しを1件も書かなかった。記録の「dropped」の行に、理由がある。',
        );
      }
      await saveHomepage(result.page);

      this.state = { ...this.state, running: false, phase: 'done' };
      this.broadcast({ kind: 'done', page: result.page });
      await this.mirror(true);
      console.log('[BuildManager] できた', { sections: result.page.sections.length, source: result.source });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = { ...this.state, running: false, phase: 'error', error: message };
      this.broadcast({ kind: 'error', message });
      await this.mirror(true);
      this.notifyFailure(message);
      console.error('[BuildManager] 失敗した', error);
    } finally {
      this.running = false;
      this.controller = null;
      this.settled = null;
      this.stopKeepalive();
      markSettled();
    }
  }

  cancel() {
    this.controller?.abort();
  }

  // ---- API キーを入れ替える -------------------------------------------------

  /**
   * API キーを入れ替える。順番に意味がある。
   *
   * 1. 新しいキーが使えるかを、先に確かめる。打ち間違いのキーで、動いているキーを上書きしない。
   * 2. 作っている最中なら、やめて、片付けが終わるのを待つ。その片付けは、前のキーで走る。
   * 3. 覚えている「途中のセッション」と「送ったファイル」の ID を忘れ、新しいキーを保存する。
   *    新しいキーが別の workspace のものなら、その ID は見えない。
   *    残しておくと、目覚ましが毎分、見えないセッションを再開しようとして失敗し続ける。
   * 4. 忘れた ID の中身を、前のキーで消してみる（決まり4）。前のキーがもう無効なら、消せない。
   *
   * エージェントと環境の ID は、そのままにする。setup.ts が毎回「まだ見えるか」を確かめ、
   * 見えなければ作り直す。ここで消すと、同じ workspace のキーだったときに二重にできる。
   */
  async replaceApiKey(newKey: string): Promise<ReplaceKeyResult> {
    if (this.replacing) return { ok: false, error: 'いま入れ替えている最中。' };
    this.replacing = true;
    this.startKeepalive();
    try {
      // 1. モデルの一覧を1件だけ聞く。料金のかからない呼び出しで、キーが使えるかがわかる。
      const next = new Anthropic({
        apiKey: newKey,
        dangerouslyAllowBrowser: true,
        maxRetries: 0,
        timeout: KEY_CHECK_TIMEOUT_MS,
      });
      try {
        await next.models.list({ limit: 1 });
      } catch (err) {
        const rejected =
          err instanceof Anthropic.APIError && (err.status === 401 || err.status === 403);
        return {
          ok: false,
          error: rejected
            ? 'このキーは Anthropic に断られた。打ち間違いか、もう無効になっている。前のキーのままにした。'
            : `キーを確かめられなかった（${err instanceof Error ? err.message : String(err)}）。前のキーのままにした。`,
        };
      }

      // 2.
      if (this.running) {
        const settled = this.settled;
        this.cancel();
        await settled;
      }

      // 3.
      const [{ apiKey: oldKey }, sessionId, fileIds] = await Promise.all([
        loadSettings(),
        extensionStore.get<string>(KEYS.activeSessionId),
        extensionStore.get<string[]>(KEYS.uploadedFileIds),
      ]);
      await Promise.all([
        extensionStore.remove(KEYS.activeSessionId),
        extensionStore.remove(KEYS.uploadedFileIds),
      ]);
      await saveSetting('apiKey', newKey);
      console.log('[BuildManager] API キーを入れ替えた');

      // 4.
      const leftovers = { sessionId, fileIds: fileIds ?? [] };
      if (!leftovers.sessionId && leftovers.fileIds.length === 0) {
        return { ok: true, leftovers: 'none' };
      }
      // 消せるのは、作ったときのキーだけ。だから新しいキーではなく、前のキーを使う。
      const failed = await this.cleanUpWith(oldKey ?? newKey, leftovers);
      if (failed.length) console.warn('[BuildManager] 前のキーで消せなかった', failed);
      return { ok: true, leftovers: failed.length ? 'failed' : 'deleted' };
    } finally {
      this.replacing = false;
      if (!this.running) this.stopKeepalive();
    }
  }

  /** 決めた長さだけ待つ。過ぎたら、消せなかったものとして返す。 */
  private async cleanUpWith(
    apiKey: string,
    leftovers: { sessionId?: string; fileIds: string[] },
  ): Promise<string[]> {
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0 });
    const timedOut = new Promise<string[]>((resolve) =>
      setTimeout(() => resolve(['時間切れ']), LEFTOVER_CLEANUP_BUDGET_MS),
    );
    return Promise.race([deleteLeftovers(client, leftovers), timedOut]);
  }

  // ---- 進み具合を、全部のタブに配る -----------------------------------------

  private onPhase(phase: RunPhase, detail?: string) {
    const mapped = stepForPhase(phase);
    const stepIndex =
      mapped === undefined ? this.state.stepIndex : Math.max(this.state.stepIndex, mapped);
    this.state = { ...this.state, phase, stepIndex, detail: detail ?? '' };
    this.broadcast({ kind: 'phase', phase, stepIndex, detail: detail ?? '' });
    void this.mirror(false);
  }

  private onText(chunk: string) {
    this.state = { ...this.state, narration: this.state.narration + chunk };
    this.broadcast({ kind: 'text', chunk });
    void this.mirror(false);
  }

  private onLog(line: string) {
    this.state = { ...this.state, logs: [...this.state.logs.slice(-LOG_RETENTION), line] };
    this.broadcast({ kind: 'log', line });
    void this.mirror(false);
  }

  // ---- 様子の写しを保存する -------------------------------------------------

  /**
   * 軽い写しを保存しておく。裏が眠っている間に開いたタブが、最後にわかっている様子をすぐに出せる。
   * 細かい変化は線で送る。保存するのは、間をあけた写しだけ。
   */
  private async mirror(force: boolean) {
    const now = Date.now();
    if (!force && now - this.lastSnapshotAt < SNAPSHOT_THROTTLE_MS) {
      this.snapshotTimer ??= setTimeout(() => {
        this.snapshotTimer = null;
        void this.mirror(true);
      }, SNAPSHOT_THROTTLE_MS);
      return;
    }

    this.lastSnapshotAt = now;
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }

    const trimmed: BuildState = {
      ...this.state,
      narration: this.state.narration.slice(-NARRATION_STORAGE_CAP),
      logs: this.state.logs.slice(-LOG_RETENTION),
    };
    await extensionStore.set(KEYS.buildSnapshot, trimmed);
  }

  // ---- 眠らされないようにする ------------------------------------------------

  private startKeepalive() {
    this.keepalive ??= setInterval(() => {
      // Chrome の軽い機能を呼ぶと、「何もしていない時間」が0に戻る。
      // 通信の最中はそれだけで起きていられる。これは、通信と通信のすき間を埋める。
      void browser.runtime.getPlatformInfo();
    }, KEEPALIVE_INTERVAL_MS);
  }

  private stopKeepalive() {
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = null;
  }

  // ---- 失敗を知らせる --------------------------------------------------------

  private notifyFailure(message: string) {
    // 知らせるのは、誰も見ていないときだけ。タブが開いていれば、そこに失敗が出ている。
    // 裏で勝手に作って失敗した場合は、何もしないと誰にも気づかれずに消える。
    if (this.ports.size > 0) return;
    try {
      browser.notifications.create({
        type: 'basic',
        iconUrl: browser.runtime.getURL('/icon/128.png'),
        title: '号外：ページを作るのに失敗した',
        message: message.slice(0, 200),
      });
    } catch {
      // 通知の権限が無いか、使えない。ほかにできることは無い。
    }
  }
}

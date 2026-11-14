import Anthropic from '@anthropic-ai/sdk';

import { runHomepageBuild, type RunPhase } from '@gogai/agent-core';

import { browserBridge } from './browser-bridge';
import {
  INITIAL_BUILD_STATE,
  LOG_RETENTION,
  stepForPhase,
  type BuildMsg,
  type BuildState,
  type PageMsg,
} from './protocol';
import { KEYS, extensionStore, loadSettings, saveHomepage } from './storage';

type Port = Parameters<Parameters<typeof browser.runtime.onConnect.addListener>[0]>[0];

/**
 * 作っている間、この間隔で Chrome の軽い機能を1回呼ぶ。
 * service worker は、何もしない時間が30秒ほど続くと眠らされる。呼ぶたびに、その時間が0に戻る。
 */
const KEEPALIVE_INTERVAL_MS = 20_000;

/** 様子の保存は、間をあける。文章が1文字出るたびに保存すると、chrome.storage があふれる。 */
const SNAPSHOT_THROTTLE_MS = 2_000;
/** あとから開いたタブに、文章の全部は要らない。動いているとわかる分だけでよい。 */
const NARRATION_STORAGE_CAP = 2_000;

/**
 * ただ1つの「作る仕事」の持ち主。
 * runHomepageBuild を service worker の中で動かし、いまの様子を持ち、
 * 同時に1つしか走らないようにし、つながっているタブ全部に進み具合を知らせ、
 * 様子の写しを間をあけて保存する。
 *
 * service worker は1つのプロフィールに1つなので、この持ち主も1つ。
 *
 * 足場：眠らされたあとの再開と、朝の自動作成は、まだ無い（ステップ9）。
 */
export class BuildManager {
  private state: BuildState = { ...INITIAL_BUILD_STATE };
  private readonly ports = new Set<Port>();
  private controller: AbortController | null = null;
  private running = false;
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
        void this.startBuild();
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

  // ---- 作る ----------------------------------------------------------------

  async startBuild() {
    if (this.running) {
      console.log('[BuildManager] startBuild は無視した。もう作っている最中');
      return; // 同時に走るのは1つだけ。2つ目の「作り始めて」は、いまの様子を見るだけになる。
    }

    // 最初の await より前に、「作っている」の印を立てる。
    // 待っている間に次の「作り始めて」が来ても、2つ目が始まらないようにする。
    this.running = true;
    this.controller = new AbortController();

    try {
      const { apiKey } = await loadSettings();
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
      console.log('[BuildManager] 作り始めた');

      // dangerouslyAllowBrowser：SDK は、ブラウザで動くとキーが他人に見える事故を心配して止める。
      // gogai では、キーの持ち主と使う人が同じなので、その事故は起きない。隠すためのサーバーも無い。
      const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

      const result = await runHomepageBuild({
        client,
        bridge: browserBridge,
        store: extensionStore,
        signal: this.controller.signal,
        callbacks: {
          onPhase: (phase, detail) => this.onPhase(phase, detail),
          onText: (chunk) => this.onText(chunk),
          onLog: (line) => this.onLog(line),
        },
      });

      // 保存するのは、エージェントが書いたままのコード。表示するときに、タブが変換する。
      await saveHomepage(result.code);

      this.state = { ...this.state, running: false, phase: 'done' };
      this.broadcast({ kind: 'done', code: result.code });
      await this.mirror(true);
      console.log('[BuildManager] できた', { bytes: result.code.length, source: result.source });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = { ...this.state, running: false, phase: 'error', error: message };
      this.broadcast({ kind: 'error', message });
      await this.mirror(true);
      console.error('[BuildManager] 失敗した', error);
    } finally {
      this.running = false;
      this.controller = null;
      this.stopKeepalive();
    }
  }

  cancel() {
    this.controller?.abort();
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
}

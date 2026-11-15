import { BuildManager } from '@/lib/build-manager';
import { AGENT_PORT, type ReplaceKeyRequest } from '@/lib/protocol';

/**
 * service worker が、作る仕事の持ち主。
 * エージェントのやりとり（BuildManager）を持ち、Anthropic からの出来事の流れを聞き、
 * ブラウザの道具をここで動かし、目覚ましで朝の自動作成を始める。
 *
 * 新しいタブのページは、AGENT_PORT という名前の線でつながる、見るだけの画面。
 * タブを全部閉じても、作る仕事は止まらない。作っている間、裏は自分で起き続ける。
 * 思いがけず止まったあとは、目覚ましが、やりかけのセッションにつなぎ直す。
 */
const HEARTBEAT_ALARM = 'homepage-heartbeat';

export default defineBackground(() => {
  const manager = new BuildManager();

  browser.runtime.onConnect.addListener((port) => {
    if (port.name === AGENT_PORT) manager.attach(port);
  });

  // API キーの入れ替え。1回聞いて、1回答える。
  // キーを入れ替えると、履歴とページの送り先が、そのキーの持ち主の所に変わる。
  // だから、頼んできたのが拡張機能自身のページ（新しいタブ）のときだけ受ける。
  // ほかのサイトに入れた scraper からの頼みは、同じ onMessage に届くが、ここで断る。
  const ownOrigin = browser.runtime.getURL('');
  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const msg = raw as Partial<ReplaceKeyRequest> | null;
    if (msg?.kind !== 'replaceApiKey' || typeof msg.key !== 'string') return;
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(ownOrigin)) return;
    void manager.replaceApiKey(msg.key).then(sendResponse);
    return true; // あとで答える、という印。これが無いと、答える前に線が閉じる。
  });

  // 1分は、chrome.alarms が許す一番短い間隔。止まったあとの保険と、朝の自動作成の確かめには十分。
  browser.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === HEARTBEAT_ALARM) void manager.tick();
  });

  browser.runtime.onStartup.addListener(() => void manager.tick());
  browser.runtime.onInstalled.addListener(() => void manager.tick());

  // 起きるたびに、最初の目覚ましを待たずに、すぐ確かめる。
  // やりかけがあれば再開し、無ければ朝の自動作成を考える。
  void manager.tick();
});

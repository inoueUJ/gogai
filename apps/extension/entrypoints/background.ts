import { BuildManager } from '@/lib/build-manager';
import { AGENT_PORT } from '@/lib/protocol';

/**
 * service worker が、作る仕事の持ち主。
 * エージェントのやりとり（BuildManager）を持ち、Anthropic からの出来事の流れを聞き、
 * ブラウザの道具をここで動かす。
 *
 * 新しいタブのページは、AGENT_PORT という名前の線でつながる、見るだけの画面。
 * タブを全部閉じても、作る仕事は止まらない。作っている間、裏は自分で起き続ける。
 *
 * 足場：眠らされたあとの再開と、朝の自動作成は、まだ無い（ステップ9）。
 */
export default defineBackground(() => {
  const manager = new BuildManager();

  browser.runtime.onConnect.addListener((port) => {
    if (port.name === AGENT_PORT) manager.attach(port);
  });
});

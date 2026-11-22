import { useEffect, useRef, useState } from "react";
import { PREVIEW_PAGE, type PreviewMsg, type SandboxMsg } from "@/lib/preview";

/** 枠を伸ばす上限。中のコードはモデルが書いたものなので、言われた数字をそのまま信じない。 */
const MAX_HEIGHT = 20000;

/**
 * エージェントが書いたページを、拡張機能の中の sandbox ページ（entrypoints/preview.sandbox）で出す。
 * モデルが書いたコードなので、拡張機能のページの中では動かさない。
 * 要るものは全部、拡張機能に入っている。新しいタブを開くたびに、通信を待つことが無い。
 *
 * ページが変わったら、枠ごと作り直す（key）。枠の高さを、残りの場所ちょうどから測り直すため。
 */
export function HomepagePreview({ code }: { code: string }) {
  return <Frame key={code} code={code} />;
}

function Frame({ code }: { code: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  /** sandbox が知らせてきた、中身の高さ。 */
  const [height, setHeight] = useState(0);

  // sandbox が「聞く準備ができた」と言うのを待つ。あとは、中身の高さの知らせを聞く。
  useEffect(() => {
    const onMessage = (event: MessageEvent<SandboxMsg>) => {
      if (event.source !== frame.current?.contentWindow) return;
      const msg = event.data;
      if (msg?.kind === "ready") setReady(true);
      if (msg?.kind === "height" && Number.isFinite(msg.height)) {
        setHeight(Math.max(0, Math.min(msg.height, MAX_HEIGHT)));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // 準備ができたら送る。
  useEffect(() => {
    if (!ready) return;
    const msg: PreviewMsg = { kind: "render", code };
    // sandbox の出どころは "null" で、名指しできない。だから宛先は "*"。送る相手は、この枠の窓だけ。
    frame.current?.contentWindow?.postMessage(msg, "*");
  }, [ready, code]);

  return (
    <iframe
      ref={frame}
      className="sec-frame"
      src={PREVIEW_PAGE}
      title="いつも見ているサイトから"
      referrerPolicy="no-referrer"
      // 枠そのものにも、同じ縛りを書いておく（manifest の CSP と二重）。
      // 万一この枠がよそのページへ移っても、そのページは、ここに書いた以上のことができない。
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
      // 枠の高さは、中身の高さ。中身が短ければ、残りの場所をちょうど埋める（伸びるが、縮まない）。
      // 枠の中にはスクロールを作らない。動くのは、タブ全体の1本だけ。
      style={{ flex: `1 0 ${height}px` }}
    />
  );
}

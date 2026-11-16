import { useEffect, useRef, useState } from "react";
import { PREVIEW_PAGE, type PreviewMsg, type SandboxMsg } from "@/lib/preview";

/**
 * エージェントが書いたページを、拡張機能の中の sandbox ページ（entrypoints/preview.sandbox）で出す。
 * モデルが書いたコードなので、拡張機能のページの中では動かさない。
 * 要るものは全部、拡張機能に入っている。新しいタブを開くたびに、通信を待つことが無い。
 */
export function HomepagePreview({ code }: { code: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  // sandbox が「聞く準備ができた」と言うのを待つ。
  useEffect(() => {
    const onMessage = (event: MessageEvent<SandboxMsg>) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.kind === "ready") setReady(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // 準備ができたときと、コードが変わるたびに送る。
  useEffect(() => {
    if (!ready) return;
    const msg: PreviewMsg = { kind: "render", code };
    // sandbox の出どころは "null" で、名指しできない。だから宛先は "*"。送る相手は、この枠の窓だけ。
    frame.current?.contentWindow?.postMessage(msg, "*");
  }, [ready, code]);

  return (
    <iframe
      ref={frame}
      src={PREVIEW_PAGE}
      title="今日のページ"
      referrerPolicy="no-referrer"
      // 大きさは親が決める。帯の下の、残り全部。
      style={{ display: "block", width: "100%", height: "100%", border: "none" }}
    />
  );
}

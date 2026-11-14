import { useEffect, useRef, useState } from "react";
import { BUILD_STEPS, LOG_RETENTION, type BuildState } from "@/lib/protocol";

/** 画面いっぱいの進み具合。左に段階の一覧、右にエージェントの文章と記録。 */
export function BuildProgress({
  state,
  onCancel,
  onBack,
}: {
  state: BuildState;
  onCancel: () => void;
  /** 前に作ったページがある状態で作り直しているときだけ渡す。そのページに戻る道になる。 */
  onBack?: () => void;
}) {
  const { stepIndex, detail, narration, logs } = state;
  const [elapsed, setElapsed] = useState(0);
  const narrRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // 流れてくる文章と記録は、いつも一番新しい行が見えるようにする。
  useEffect(() => {
    if (narrRef.current) narrRef.current.scrollTop = narrRef.current.scrollHeight;
  }, [narration]);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");

  return (
    <div className="build">
      <div className="build-left">
        <div className="build-panel">
          <div className="build-top">
            <span className="build-title">今日のページを作っている</span>
            <span className="build-elapsed">
              {mm}:{ss}
            </span>
          </div>

          <ol className="build-steps">
            {BUILD_STEPS.map((step, i) => {
              const status = i < stepIndex ? "done" : i === stepIndex ? "active" : "pending";
              return (
                <li key={step.label} className={`build-step ${status}`}>
                  <span className="build-marker">{status === "done" ? "✓" : i + 1}</span>
                  <div className="build-step-body">
                    <div className="build-step-label">{step.label}</div>
                    {status === "active" && detail && <div className="build-step-detail">{detail}</div>}
                  </div>
                </li>
              );
            })}
          </ol>

          <div style={{ display: "flex", gap: 10 }}>
            <button className="build-cancel" onClick={onCancel}>
              やめる
            </button>
            {onBack && (
              <button className="build-cancel" style={{ background: "transparent" }} onClick={onBack}>
                ← 前のページに戻る
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="build-right">
        <div className="build-panel">
          <div className="build-eyebrow">エージェント</div>
          <div className="build-narration" ref={narrRef}>
            {narration || "準備中。最近見ていたものを読んでいる…"}
          </div>

          {logs.length > 0 && (
            <>
              <div className="build-eyebrow build-log-label">記録</div>
              <pre className="build-log" ref={logRef}>
                {logs.slice(-LOG_RETENTION).join("\n")}
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

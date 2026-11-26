import { useState } from "react";
import {
  MAX_PAGES_PER_CALL,
  MAX_PINNED_URLS,
  MODEL_CHOICES,
  normalizeBlockList,
  parsePinnedUrls,
  type HomepageModel,
} from "@gogai/agent-core";
import { looksLikeApiKey, maskApiKey } from "@/lib/api-key";
import type { ReplaceKeyResult } from "@/lib/protocol";
import { btn } from "./ui";

/** 入れ替えの結果を、画面に出す1文にする。 */
function describeReplaced(result: ReplaceKeyResult): string {
  if (!result.ok) return result.error;
  if (result.leftovers === "deleted") return "入れ替えた。前のキーで残っていたセッションとファイルも消した。";
  if (result.leftovers === "failed")
    return "入れ替えた。ただし、前のキーで残っていたセッションかファイルを消せなかった。前のキーの Console で確かめる。";
  return "入れ替えた。次に作るときから、新しいキーを使う。";
}

export function SettingsModal({
  initialPrompt,
  blockedSites,
  pinnedUrls,
  apiKey,
  onReplaceKey,
  model,
  onChangeModel,
  autoRebuild,
  onToggleAutoRebuild,
  onClose,
  onSave,
}: {
  initialPrompt: string;
  blockedSites: string[];
  /** 必ず読むページ。履歴からは出てこない「誰を読むか」を、URL で渡す。ページでもフィードでもよい。 */
  pinnedUrls: string[];
  apiKey: string;
  /** キーは、ほかの設定と別に、その場で入れ替える。キーを変えるだけで作り直し（料金）にならないように。 */
  onReplaceKey: (key: string) => Promise<ReplaceKeyResult>;
  model: HomepageModel;
  onChangeModel: (next: HomepageModel) => void;
  autoRebuild: boolean;
  onToggleAutoRebuild: (next: boolean) => void;
  onClose: () => void;
  onSave: (prompt: string, blockedSites: string[], pinnedUrls: string[]) => void;
}) {
  const [draft, setDraft] = useState(initialPrompt);
  const [blockedDraft, setBlockedDraft] = useState(blockedSites.join("\n"));
  const [pinnedDraft, setPinnedDraft] = useState(pinnedUrls.join("\n"));
  // 書いている途中から、どの行を読み、どの行を読まないかを出す。
  // 打ち間違えた URL が、黙って消えないようにする。「読まないサイト」は、いま書いてある方で確かめる。
  const blockedList = normalizeBlockList(blockedDraft.split("\n"));
  const pinned = parsePinnedUrls(pinnedDraft.split("\n"), blockedList);
  const [keyDraft, setKeyDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [keyResult, setKeyResult] = useState<ReplaceKeyResult | null>(null);
  const keyInvalid = keyDraft.trim() !== "" && !looksLikeApiKey(keyDraft);
  const canReplace = looksLikeApiKey(keyDraft) && !replacing;

  const replaceKey = async () => {
    setReplacing(true);
    setKeyResult(null);
    const result = await onReplaceKey(keyDraft.trim());
    setKeyResult(result);
    if (result.ok) setKeyDraft("");
    setReplacing(false);
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0,0,0,0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div style={{ backgroundColor: "white", borderRadius: 8, padding: 24, width: "90%", maxWidth: 600, maxHeight: "90vh", overflowY: "auto" }}>
        <h2 style={{ marginTop: 0, color: "#333" }}>ページを自分好みにする</h2>
        <p style={{ color: "#666" }}>いつもの注文。毎回の頼み方に付け足される。エージェントの元の方針より優先される。</p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="例：「技術ニュースを中心に」「仕事で使っている道具のリリースを先に」"
          style={{
            width: "100%",
            minHeight: 200,
            padding: 12,
            fontSize: 14,
            borderRadius: 4,
            border: "1px solid #ddd",
            fontFamily: "inherit",
          }}
        />
        <label style={{ display: "block", marginTop: 16, color: "#333", fontSize: 14 }}>
          必ず読むページ
          <textarea
            value={pinnedDraft}
            onChange={(e) => setPinnedDraft(e.target.value)}
            placeholder={"例：\nhttps://example.com/feed（ブログやニュースのフィード）\nhttps://example.com/lists/123（SNS のリスト）"}
            aria-describedby="pinned-urls-help pinned-urls-status"
            style={{ width: "100%", boxSizing: "border-box", minHeight: 80, marginTop: 8, padding: 12, fontSize: 14, borderRadius: 4, border: "1px solid #ddd", fontFamily: "inherit" }}
          />
        </label>
        <p id="pinned-urls-help" style={{ color: "#888", fontSize: 12, margin: "6px 0 0" }}>
          1行に1つ。ページの URL でも、フィード（RSS、Atom）の URL でもよい。合わせて最大{MAX_PINNED_URLS}個。
          フィードは、窓を開かずに直接読む。履歴から選ぶページは減らない。
          ふつうのページ（SNS のリストなど）は、ログインしないと見えないものも読める。
          その代わり、読んでいる間（1ページ15秒ほど）、そのページの窓が前に出て、キー入力もそちらに向く。毎朝の自動作成でも出る。
          ふつうのページを書いた分だけ、履歴から選ぶページが減る（合わせて{MAX_PAGES_PER_CALL}ページまで）。
        </p>
        <p
          id="pinned-urls-status"
          role="status"
          style={{ color: pinned.rejected.length ? "#c0392b" : "#888", fontSize: 12, margin: "4px 0 0" }}
        >
          {pinned.urls.length > 0 && `${pinned.urls.length}件を読む。`}
          {pinned.rejected.map(({ line, reason }) => `読まない行：${line}（${reason}）。`).join("")}
        </p>
        <label style={{ display: "block", marginTop: 16, color: "#333", fontSize: 14 }}>
          エージェントが決して読まないサイト
          <textarea
            value={blockedDraft}
            onChange={(e) => setBlockedDraft(e.target.value)}
            aria-describedby="blocked-sites-help"
            style={{ width: "100%", boxSizing: "border-box", minHeight: 120, marginTop: 8, padding: 12, fontSize: 14, borderRadius: 4, border: "1px solid #ddd", fontFamily: "inherit" }}
          />
        </label>
        <p id="blocked-sites-help" style={{ color: "#888", fontSize: 12, margin: "6px 0 0" }}>
          1行に1つ。下の階層のドメインも含まれる。*.example.com という書き方もできる。
        </p>
        <label
          style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 16, color: "#333", fontSize: 14 }}
        >
          モデル
          <select
            value={model}
            onChange={(e) => onChangeModel(e.target.value as HomepageModel)}
            style={{ padding: "4px 8px", fontSize: 14, borderRadius: 4, border: "1px solid #ddd" }}
          >
            {MODEL_CHOICES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginTop: 16,
            color: "#333",
            fontSize: 14,
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={autoRebuild}
            onChange={(e) => onToggleAutoRebuild(e.target.checked)}
          />
          毎朝、自動で作り直す
        </label>
        <p style={{ color: "#888", fontSize: 12, margin: "6px 0 0" }}>
          入れておくと、1日に1回、朝の分を裏で作る（朝5時から12時の間で、Chrome が最初に開いているとき）。
          次に開くタブに、新しいページが出る。API キーの料金がかかる。
        </p>
        <label style={{ display: "block", marginTop: 16, color: "#333", fontSize: 14 }}>
          Anthropic の API キー{" "}
          <span style={{ color: "#888", fontFamily: "ui-monospace, monospace" }}>（いま：{maskApiKey(apiKey)}）</span>
          <span style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input
              type="password"
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder="新しいキー（sk-ant-...）"
              autoComplete="off"
              aria-describedby="api-key-help"
              style={{ flex: 1, minWidth: 0, boxSizing: "border-box", padding: 10, fontSize: 14, borderRadius: 4, border: `1px solid ${keyInvalid ? "#c0392b" : "#ddd"}`, fontFamily: "ui-monospace, monospace" }}
            />
            <button
              type="button"
              onClick={replaceKey}
              disabled={!canReplace}
              style={{ ...btn, backgroundColor: "#555", opacity: canReplace ? 1 : 0.5, whiteSpace: "nowrap" }}
            >
              {replacing ? "確かめている…" : "キーを入れ替える"}
            </button>
          </span>
        </label>
        <p
          id="api-key-help"
          role="status"
          style={{ color: keyInvalid || (keyResult && !keyResult.ok) ? "#c0392b" : "#888", fontSize: 12, margin: "6px 0 0" }}
        >
          {keyInvalid
            ? "Anthropic のキーの形ではない。キーは sk-ant- で始まる。"
            : keyResult
              ? describeReplaced(keyResult)
              : "押すと、新しいキーが使えるかを確かめてから入れ替える。作り直しはしない。作っている最中なら、その仕事はやめる。"}
        </p>
        <div style={{ display: "flex", gap: 12, marginTop: 20, justifyContent: "flex-end" }}>
          <button
            onClick={onClose}
            style={{ ...btn, backgroundColor: "white", color: "#333", border: "1px solid #ddd" }}
          >
            やめる
          </button>
          <button onClick={() => onSave(draft, blockedList, pinned.urls)} style={btn}>
            保存して作り直す
          </button>
        </div>
      </div>
    </div>
  );
}

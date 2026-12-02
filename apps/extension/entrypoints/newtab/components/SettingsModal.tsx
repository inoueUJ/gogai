import { useState } from "react";
import {
  MODEL_CHOICES,
  fromPinnedEntries,
  normalizeBlockList,
  toPinnedEntries,
  type HomepageModel,
  type PinnedGroup,
  type PinnedInfo,
} from "@gogai/agent-core";
import { looksLikeApiKey, maskApiKey } from "@/lib/api-key";
import { faviconUrl } from "@/lib/favicon";
import type { ReplaceKeyResult } from "@/lib/protocol";
import { PinnedList } from "./PinnedList";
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
  blockedSites,
  pinnedUrls,
  pinnedGroups,
  pinnedInfo,
  apiKey,
  onReplaceKey,
  model,
  onChangeModel,
  autoRebuild,
  onToggleAutoRebuild,
  onClose,
  onSave,
}: {
  blockedSites: string[];
  /** 必ず読むページ。履歴からは出てこない「誰を読むか」を、URL で渡す。ページでもフィードでもよい。 */
  pinnedUrls: string[];
  /** 枠。必ず読むページのいくつかを、名前を付けてまとめたもの。紙面で1つのセクションになる。 */
  pinnedGroups: PinnedGroup[];
  /** 必ず読むページの、名前と読み方。前に作ったときに分かったこと。まだ読んでいないページの分は、無い。 */
  pinnedInfo: PinnedInfo;
  apiKey: string;
  /** キーは、ほかの設定と別に、その場で入れ替える。キーを変えるだけで作り直し（料金）にならないように。 */
  onReplaceKey: (key: string) => Promise<ReplaceKeyResult>;
  model: HomepageModel;
  onChangeModel: (next: HomepageModel) => void;
  autoRebuild: boolean;
  onToggleAutoRebuild: (next: boolean) => void;
  onClose: () => void;
  onSave: (blockedSites: string[], pinnedUrls: string[], pinnedGroups: PinnedGroup[]) => void;
}) {
  const [blockedDraft, setBlockedDraft] = useState(blockedSites.join("\n"));
  // 必ず読むページの一覧は、札と枠で触る（PinnedList）。ここで持つのは下書きで、保存するまで元の設定は変わらない。
  // 保存の形（URL の並びと、枠）と、触る形（上から順に、札か枠）は別。開くときと保存するときに、行き来する。
  const [pinnedDraft, setPinnedDraft] = useState(() => toPinnedEntries(pinnedUrls, pinnedGroups));
  // 「読まないサイト」は、いま書いてある方で確かめる。入っているページの札は、その場で「読まない」と出る。
  const blockedList = normalizeBlockList(blockedDraft.split("\n"));
  const savePinned = () => {
    const { urls, groups } = fromPinnedEntries(pinnedDraft);
    onSave(blockedList, urls, groups);
  };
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
        <h2 style={{ marginTop: 0, color: "#333" }}>設定</h2>
        <PinnedList
          entries={pinnedDraft}
          info={pinnedInfo}
          blockedSites={blockedList}
          onChange={setPinnedDraft}
          iconFor={faviconUrl}
        />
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
          <button onClick={savePinned} style={btn}>
            保存して作り直す
          </button>
        </div>
      </div>
    </div>
  );
}

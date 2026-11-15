import { expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import { deleteLeftovers } from "@gogai/agent-core";
import { looksLikeApiKey, maskApiKey } from "../apps/extension/lib/api-key";

test("キーの形：sk-ant- で始まるものだけ通す。前後の空白は気にしない", () => {
  expect(looksLikeApiKey("sk-ant-api03-abc")).toBe(true);
  expect(looksLikeApiKey("  sk-ant-api03-abc\n")).toBe(true);
  expect(looksLikeApiKey("sk-proj-abc")).toBe(false);
  expect(looksLikeApiKey("")).toBe(false);
});

test("隠した表示：最後の4文字だけ出す", () => {
  const masked = maskApiKey("sk-ant-api03-SECRETSECRET-wxyz");
  expect(masked).toBe("sk-ant-…wxyz");
  expect(masked).not.toContain("SECRET");
});

/** 呼ばれたことを記録するだけの、にせの client。 */
function fakeClient(opts: { status?: string; fail?: Record<string, { status: number }> } = {}) {
  const calls: string[] = [];
  const run = (name: string) => {
    calls.push(name);
    const err = opts.fail?.[name];
    if (err) throw Object.assign(new Error(`${err.status} error`), err);
  };
  const client = { beta: {
    files: { delete: async (id: string) => run(`files.delete ${id}`) },
    sessions: {
      retrieve: async () => ({ status: opts.status ?? "idle" }),
      delete: async (id: string) => run(`sessions.delete ${id}`),
      events: { send: async () => run("interrupt") },
    },
  } } as unknown as Anthropic;
  return { client, calls };
}

test("残りの片付け：ファイルを全部消し、セッションも消す", async () => {
  const { client, calls } = fakeClient();
  const failed = await deleteLeftovers(client, { sessionId: "s1", fileIds: ["f1", "f2"] });
  expect(failed).toEqual([]);
  expect(calls.sort()).toEqual(["files.delete f1", "files.delete f2", "sessions.delete s1"]);
});

test("残りの片付け：セッションが無ければ、ファイルだけ消す", async () => {
  const { client, calls } = fakeClient();
  expect(await deleteLeftovers(client, { fileIds: ["f1"] })).toEqual([]);
  expect(calls).toEqual(["files.delete f1"]);
});

test("残りの片付け：404（もう無い）は、消せたのと同じに数える", async () => {
  const { client } = fakeClient({ fail: { "files.delete f1": { status: 404 }, "sessions.delete s1": { status: 404 } } });
  expect(await deleteLeftovers(client, { sessionId: "s1", fileIds: ["f1"] })).toEqual([]);
});

test("残りの片付け：前のキーが無効（401）なら、消せなかったものを返す。1つ失敗しても残りは試す", async () => {
  const { client, calls } = fakeClient({ fail: { "files.delete f1": { status: 401 } } });
  const failed = await deleteLeftovers(client, { sessionId: "s1", fileIds: ["f1", "f2"] });
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain("file f1");
  expect(calls).toContain("files.delete f2");
  expect(calls).toContain("sessions.delete s1");
});

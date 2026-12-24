import type Anthropic from "@anthropic-ai/sdk";
import { HOMEPAGE_SYSTEM_PROMPT } from "./prompt";
import { GET_HISTORY_SCHEMA, GET_PAGE_HTML_SCHEMA } from "./schemas";
import type { KVStore } from "./types";

/** Models offered in Settings. The first is the default. */
export const MODEL_CHOICES = [
  { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
] as const;

export type HomepageModel = (typeof MODEL_CHOICES)[number]["id"];

export const DEFAULT_MODEL: HomepageModel = "claude-sonnet-5-6";

/** 前の版で選べたモデルと、それを引き継ぐモデル。 */
const REPLACED_MODELS: ReadonlyMap<unknown, HomepageModel> = new Map([
  ["claude-sonnet-5-5", "claude-sonnet-5-6"],
  ["claude-opus-5-5", "claude-opus-5-6"],
]);

/**
 * 保存してあったモデルを、いま選べるモデルに直す。
 * 前の版のモデルは、同じ種類の新しいモデルに読み替える（Opus を選んでいた人が、黙って Sonnet にならないように）。
 * 何も保存されていないか、知らないモデルなら、既定に戻す。
 */
export function readModel(saved: unknown): HomepageModel {
  return MODEL_CHOICES.find((m) => m.id === saved)?.id ?? REPLACED_MODELS.get(saved) ?? DEFAULT_MODEL;
}

/**
 * An agent is pinned to its model, so each model gets its own cached agent.
 * Switching back and forth reuses them instead of provisioning a new one per switch.
 */
export function agentIdKey(model: HomepageModel): string {
  return `agentId-${model.replace(/^claude-/, "")}`;
}

export const STORAGE_KEYS = {
  apiKey: "apiKey",
  agentVersion: "agentVersion",
  environmentId: "environmentId",
  activeSessionId: "activeSessionId",
  uploadedFileIds: "uploadedFileIds",
  /** 作っている最中に読んだページと、そこから抜き出した記事。裏が止まって再開しても、紙面を組み立てられるように。 */
  buildMemo: "buildMemo",
  /** 前の日までに載せた記事。毎日同じ記事が上に来ないように（page-model.ts）。 */
  shownHistory: "shownHistory",
  /** 必ず読むページの、名前と読み方。前に作ったときに分かったこと。設定の札に出す（pinned-info.ts）。 */
  pinnedInfo: "pinnedInfo",
  /** AI がフィードの記事に書いた見出し。出どころごとに覚える。同じ記事を、毎日 AI に渡さないように（headlines.ts）。 */
  headlines: "headlines",
} as const;

const ENVIRONMENT_NAME = "gogai-builder-env";
const AGENT_NAME = "gogai-builder";

/**
 * Agents and environments are persistent, versioned objects — not per-run
 * parameters. Create them once, cache the IDs, and reuse them; creating one per
 * build silently accumulates orphans and pays creation latency every run.
 */
export async function ensureEnvironment(
  client: Anthropic,
  store: KVStore,
): Promise<string> {
  const cached = await store.get<string>(STORAGE_KEYS.environmentId);
  if (cached) {
    // Verify it still exists — an archived/deleted env fails at session create,
    // which is a much more confusing place to discover it.
    try {
      const env = await client.beta.environments.retrieve(cached);
      if (!env.archived_at) return cached;
    } catch {
      await store.remove(STORAGE_KEYS.environmentId);
    }
  }

  // Environment names are unique per org: adopt an existing one before creating.
  for await (const env of client.beta.environments.list()) {
    if (env.name === ENVIRONMENT_NAME && !env.archived_at) {
      await store.set(STORAGE_KEYS.environmentId, env.id);
      return env.id;
    }
  }

  const env = await client.beta.environments.create({
    name: ENVIRONMENT_NAME,
    description: "Sandbox for the AI homepage builder.",
    config: { type: "cloud", networking: { type: "unrestricted" } },
  });
  await store.set(STORAGE_KEYS.environmentId, env.id);
  return env.id;
}

/**
 * Everything an agent is created from. A cached agent keeps whatever prompt and
 * tools it was created with, so a fingerprint of this rides along in its
 * metadata; when the code changes (e.g. after pulling an update), the agent is
 * updated in place instead of silently running the old definition.
 */
function agentDefinition(model: HomepageModel) {
  return {
    name: AGENT_NAME,
    model,
    description: "使う人の閲覧履歴から、その人向けの紙面を作る。",
    system: HOMEPAGE_SYSTEM_PROMPT,
    tools: [
      {
        type: "agent_toolset_20260401",
        // `bash` stays off. We are reading scraped HTML, not running code, and
        // page content is by definition untrusted input — leaving bash enabled
        // widens the blast radius of a prompt injection from a scraped page.
        default_config: { enabled: false },
        configs: [
          { name: "read", enabled: true },
          { name: "grep", enabled: true },
          { name: "glob", enabled: true },
          { name: "write", enabled: true },
        ],
      },
      {
        type: "custom",
        name: "getHistory",
        description:
          "使う人が最近よく見ているサイトの一覧を、点数の高い順に返す。サイトごとに、見た回数、" +
          "見たページの数、最後に見た日時、点数、ページの題の例が少し入る。最初に1回だけ呼ぶ。",
        input_schema: GET_HISTORY_SCHEMA,
      },
      {
        type: "custom",
        name: "getPageHtml",
        description:
          "URL を、使う人の本物の（ログインした）ブラウザで開き、HTML を掃除して、作業場に置く。" +
          "ページごとに mountPath と大きさを、読めなかったページは理由と一緒に返す。" +
          "返ってきた mountPath を grep と read で読む。ほかの取り方より、こちらを使う。" +
          "ログインしないと見えないページも、JavaScript で作られるページも見える。",
        input_schema: GET_PAGE_HTML_SCHEMA,
      },
    ],
  } satisfies Anthropic.Beta.AgentCreateParams;
}

async function fingerprint(definition: object): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(definition));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function ensureAgent(
  client: Anthropic,
  store: KVStore,
  model: HomepageModel = DEFAULT_MODEL,
): Promise<string> {
  const definition = agentDefinition(model);
  const metadata = { config: await fingerprint(definition) };
  const key = agentIdKey(model);
  const cached = await store.get<string>(key);
  const existing = cached
    ? await client.beta.agents.retrieve(cached).catch(() => null)
    : null;
  if (existing) {
    // Outside the retrieve fallback on purpose: a failed update should surface,
    // not quietly orphan this agent and create a new one every build.
    if (existing.metadata?.config !== metadata.config) {
      await client.beta.agents.update(existing.id, { version: existing.version, ...definition, metadata });
    }
    return existing.id;
  }
  if (cached) await store.remove(key);

  const agent = await client.beta.agents.create({ ...definition, metadata });

  await store.set(key, agent.id);
  await store.set(STORAGE_KEYS.agentVersion, agent.version);
  return agent.id;
}

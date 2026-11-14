/**
 * 本物の API に向けて動かす（.env に ANTHROPIC_API_KEY が要る）。
 *
 * 拡張機能が動かすのと同じ orchestrator を、にせの履歴と、ターミナルからの取得で動かす。
 * 確かめること：エージェントと環境の使い回し、セッションの始めから終わりまで、
 * 道具のやりとり、ページを作業場に置くこと、作業場での grep と read、
 * 書かれたページ、後片付け。
 *
 * 動かし方：pnpm agent:run
 */
import Anthropic from '@anthropic-ai/sdk';

import { mkdirSync, writeFileSync } from 'node:fs';

import { runHomepageBuild } from '@gogai/agent-core';

import { FileKVStore, OUT_DIR, OUT_PATH, STATE_PATH, nodeBridge } from './node-bridge';

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY が無い（.env に書く）');

  const client = new Anthropic({ apiKey });
  const store = new FileKVStore(STATE_PATH);

  mkdirSync(OUT_DIR, { recursive: true });

  const started = Date.now();
  let lastPhase = '';

  const result = await runHomepageBuild({
    client,
    bridge: nodeBridge,
    store,
    userSystemPrompt: process.env.HOMEPAGE_PROMPT,
    callbacks: {
      // 段階が変わったら見出しを出す（水色）。
      onPhase: (phase, detail) => {
        if (phase !== lastPhase) {
          lastPhase = phase;
          process.stdout.write(`\n\x1b[36m[${phase}]\x1b[0m${detail ? ' ' + detail : ''}\n`);
        }
      },
      // エージェントが話した文章は、そのまま出す。
      onText: (text) => process.stdout.write(text),
      // 細かい記録は、灰色で出す。
      onLog: (line) => process.stdout.write(`\n\x1b[90m  · ${line}\x1b[0m\n`),
    },
  });

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  writeFileSync(OUT_PATH, result.code);

  console.log('\n\n========== RESULT ==========');
  console.log(`session      : ${result.sessionId}`);
  console.log(`source       : ${result.source}`);
  console.log(`code length  : ${result.code.length} bytes`);
  console.log(`elapsed      : ${elapsed}s`);
  console.log(`written to   : ${OUT_PATH}`);

  // 形の確かめ。prompt.ts に書いた「出来上がりの決まり」を守っているか。
  const checks: Array<[string, boolean]> = [
    ['部品を default で外に出している', /export\s+default\s+(function\s+)?PersonalizedHomepage\b/.test(result.code)],
    ['React を読み込んでいる', /import\s+React/.test(result.code)],
    ['React 以外を読み込んでいない', !/from\s+['"](?!react['"])[^'"]+['"]/.test(result.code)],
    ['本物のリンクがある', /https?:\/\//.test(result.code)],
  ];

  console.log('\n========== CONTRACT ==========');
  let ok = true;
  for (const [label, pass] of checks) {
    console.log(`${pass ? '✅' : '❌'} ${label}`);
    if (!pass) ok = false;
  }

  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('\n[run-agent] 失敗:', err);
  process.exit(1);
});

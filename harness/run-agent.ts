/**
 * 本物の API に向けて動かす（.env に ANTHROPIC_API_KEY が要る）。
 *
 * 拡張機能が動かすのと同じ orchestrator を、にせの履歴で動かす。
 * いまはまだ途中。履歴を渡す所までで、ページは書かない（5d で足す）。
 *
 * 動かし方：pnpm agent:run
 */
import Anthropic from '@anthropic-ai/sdk';

import { runHomepageBuild } from '@gogai/agent-core';

import { FileKVStore, STATE_PATH, nodeBridge } from './node-bridge';

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY が無い（.env に書く）');

  const client = new Anthropic({ apiKey });
  const store = new FileKVStore(STATE_PATH);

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

  console.log('\n\n========== RESULT ==========');
  console.log(`session      : ${result.sessionId}`);
  console.log(`elapsed      : ${elapsed}s`);
  console.log(`final message: ${result.finalMessage.length} 文字`);
}

main().catch((err) => {
  console.error('\n[run-agent] 失敗:', err);
  process.exit(1);
});

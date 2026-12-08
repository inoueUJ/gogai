/**
 * 本物の API に向けて動かす（.env に ANTHROPIC_API_KEY が要る）。
 *
 * 拡張機能が動かすのと同じ orchestrator を、にせの履歴と、ターミナルからの取得で動かす。
 * 確かめること：エージェントと環境の使い回し、セッションの始めから終わりまで、
 * 道具のやりとり、ページを作業場に置くこと、作業場での grep と read、
 * 書かれた紙面のデータ、号外による組み立て、後片付け。
 *
 * 動かし方：pnpm agent:run
 */
import Anthropic from '@anthropic-ai/sdk';

import { mkdirSync, writeFileSync } from 'node:fs';

import { MAX_ITEMS_PER_SECTION, runHomepageBuild } from '@gogai/agent-core';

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
    // 必ず読むページ。カンマで区切る。ここはログインしていないので、公開のページでしか試せない。
    pinnedUrls: process.env.HOMEPAGE_PINNED?.split(','),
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

  writeFileSync(OUT_PATH, JSON.stringify(result.page, null, 2));

  const { page, feeds } = result;
  const items = page.sections.flatMap((s) => s.items);
  /** 日本語の字（かな、漢字）が1つも無い見出し。 */
  const notJapanese = items.filter((e) => !/[\u3040-\u30ff\u4e00-\u9fff]/.test(e.headline));
  console.log('\n\n========== RESULT ==========');
  console.log(`session      : ${result.sessionId}`);
  console.log(`source       : ${result.source}`);
  console.log(`sections     : ${page.sections.map((s) => `${s.name}（${s.items.length}）`).join('、')}`);
  console.log(`today's top  : ${page.top.map((e) => e.headline).join(' / ')}`);
  console.log(`quiz         : ${page.quiz.length}`);
  // フィードの記事は、AI が選ばない。渡した全部に見出しを書いたかを、ここで数える。
  console.log(`feed articles: AI に渡した ${feeds.given}、AI が書いた ${feeds.written}、書き漏らし ${feeds.given - feeds.written}、元の題のまま出した ${feeds.untitled}`);
  console.log(`elapsed      : ${elapsed}s`);
  console.log(`written to   : ${OUT_PATH}`);

  // 形の確かめ。紙面の決まり（docs/page-design.md）を守っているか。
  const checks = [
    { label: '載せる記事がある', pass: items.length > 0 },
    { label: 'リンクは全部 http か https', pass: items.every((e) => /^https?:\/\//.test(e.url)) },
    { label: '絵は全部 https', pass: items.every((e) => !e.image || e.image.startsWith('https://')) },
    { label: `1つのセクションに${MAX_ITEMS_PER_SECTION}件まで`, pass: page.sections.every((s) => s.items.length <= MAX_ITEMS_PER_SECTION) },
    { label: '今日の3本は3つまでで、どれも新しい', pass: page.top.length <= 3 && page.top.every((e) => e.fresh) },
    { label: 'クイズは、新しい1位の記事だけ', pass: page.quiz.every((q) => page.sections.some((s) => s.items[0]?.url === q.url && s.items[0].fresh)) },
    // AI が見出しを書かなかったフィードの記事は、元の題のまま出す。英語の題は、その数まで。
    { label: 'AI が書いた見出しは日本語', pass: notJapanese.length <= feeds.untitled },
    { label: 'フィードの記事は、渡した全部に AI が見出しを書いた', pass: feeds.written === feeds.given },
  ];

  console.log('\n========== CHECKS ==========');
  let ok = true;
  for (const { label, pass } of checks) {
    console.log(`${pass ? '✅' : '❌'} ${label}`);
    if (!pass) ok = false;
  }

  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('\n[run-agent] 失敗:', err);
  process.exit(1);
});

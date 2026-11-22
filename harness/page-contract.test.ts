import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { transform } from "sucrase";
import { HOMEPAGE_SYSTEM_PROMPT, checkPageContract, contractViolations } from "@gogai/agent-core";
import { SAMPLE_HOMEPAGE } from "./fixtures/sample-homepage";

describe("checkPageContract", () => {
  test("the sample page keeps every rule", () => {
    expect(contractViolations(SAMPLE_HOMEPAGE)).toEqual([]);
  });

  test("a page that styles itself is caught", () => {
    const styled = SAMPLE_HOMEPAGE.replace('<div className="g-page">', '<div className="g-page" style={{ background: "#000" }}>');
    expect(contractViolations(styled)).toEqual(["見た目を自分で決めていない（style が無い）"]);
  });

  test("emoji, images and a missing frame are caught", () => {
    expect(contractViolations(SAMPLE_HOMEPAGE.replace("今日の締め切り", "🔥 今日の締め切り"))).toEqual([
      "絵文字を使っていない",
    ]);
    expect(contractViolations(SAMPLE_HOMEPAGE.replace("<small>確かめ用のイベントサイト</small>", '<img src="https://x.example.org/a.png" />'))).toEqual([
      "画像を置いていない",
    ]);
    expect(contractViolations(SAMPLE_HOMEPAGE.replace('className="g-page"', 'className="page"'))).toEqual([
      "決まった枠（g-page）で書いている",
    ]);
  });

  test("an import other than React is caught", () => {
    const withLib = SAMPLE_HOMEPAGE.replace("import React from 'react';", "import React from 'react';\nimport x from 'lodash';");
    expect(contractViolations(withLib)).toEqual(["React 以外を読み込んでいない"]);
  });

  test("every check has a label a person can read", () => {
    for (const check of checkPageContract(SAMPLE_HOMEPAGE)) expect(check.label.length).toBeGreaterThan(5);
  });
});

describe("the sample page and the prompt agree", () => {
  test("the sample renders, the same way the preview sandbox runs it", () => {
    const js = transform(SAMPLE_HOMEPAGE, { transforms: ["typescript", "jsx", "imports"], jsxRuntime: "classic", production: true }).code;
    const module_ = { exports: {} as Record<string, unknown> };
    new Function("require", "module", "exports", "React", js)(() => React, module_, module_.exports, React);
    const html = renderToString(React.createElement(module_.exports.default as React.ElementType));
    expect(html).toContain('class="g-page"');
    expect(html).toContain('class="g-block g-wide"');
    // 人の発言は、新しい形を足さず、いまの形で書く。リンクの字が発言、small が言った人。
    expect(html).toContain("<h3>追っている人から</h3>");
    expect(html).toContain(
      '<a href="https://social.example.org/person1/status/111">確かめ用の道具に、新しい機能を足した。設定の画面から使える。</a><small>確かめ用の人1（@person1）</small>',
    );
  });

  test("the prompt names every class the stylesheet styles, and no longer invites decoration", () => {
    for (const name of ["g-page", "g-block", "g-wide"]) expect(HOMEPAGE_SYSTEM_PROMPT).toContain(name);
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toContain("Emoji are fine");
    expect(HOMEPAGE_SYSTEM_PROMPT).not.toContain("differ day to day");
  });
});

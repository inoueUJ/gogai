import { transform } from "sucrase";

/**
 * エージェントが書いた TSX を、表示用の sandbox が動かせる CommonJS に直す。
 * 直せなかったら、その理由を投げるだけのコードを返す。sandbox が、理由を画面に出す。
 */
export function toRenderable(tsx: string): string {
  try {
    return transform(tsx, { transforms: ["typescript", "imports", "jsx"] }).code.replace(`"use strict";`, "");
  } catch (err) {
    console.warn("[transpile] sucrase が失敗した", err);
    const message = `ページのコードを直せなかった：${err instanceof Error ? err.message : String(err)}`;
    return `throw new Error(${JSON.stringify(message)});`;
  }
}

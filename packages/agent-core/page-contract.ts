/**
 * エージェントが書いたページが、prompt.ts の「出来上がりの決まり」を守っているかを確かめる。
 *
 * 指示文は、お願いでしかない。モデルは、たまに破る。だから、破ったことに気づける道具を別に持つ。
 * ここは確かめるだけで、直さない。破っていても、ページは表示できる（見た目が決まりから外れるだけ）。
 * コードを動かさず、文字として読む。動かして確かめるのは harness/verify-homepage.ts の仕事。
 */

export interface ContractCheck {
  /** 何を確かめたか。人が読む文。 */
  label: string;
  pass: boolean;
}

/** 絵文字と、絵として出る記号。 */
const PICTOGRAPH = /\p{Extended_Pictographic}/u;

export function checkPageContract(code: string): ContractCheck[] {
  return [
    {
      label: "部品を default で外に出している",
      pass: /export\s+default\s+(function\s+)?PersonalizedHomepage\b/.test(code),
    },
    { label: "React を読み込んでいる", pass: /import\s+React/.test(code) },
    { label: "React 以外を読み込んでいない", pass: !/from\s+['"](?!react['"])[^'"]+['"]/.test(code) },
    { label: "本物のリンクがある", pass: /https?:\/\//.test(code) },
    { label: "決まった枠（g-page）で書いている", pass: /className=["']g-page["']/.test(code) },
    { label: "見た目を自分で決めていない（style が無い）", pass: !/\bstyle\s*=|<style\b/.test(code) },
    { label: "画像を置いていない", pass: !/<img\b|<svg\b|<picture\b/.test(code) },
    { label: "絵文字を使っていない", pass: !PICTOGRAPH.test(code) },
  ];
}

/** 破っている決まりの一覧。全部守っていれば、空。 */
export function contractViolations(code: string): string[] {
  return checkPageContract(code)
    .filter((check) => !check.pass)
    .map((check) => check.label);
}

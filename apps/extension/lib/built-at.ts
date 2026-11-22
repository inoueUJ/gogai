/**
 * 「いつ作ったページか」を、ひと目で分かる言葉にする。
 * 例: 「今日 6:02 に作成」「昨日 21:40 に作成」「11月14日に作成」。
 * 日付の境目は、この Mac の時計（ローカル時刻）で数える。
 */
export function describeBuiltAt(timestamp: string, now: Date): string {
  const built = new Date(timestamp);
  if (Number.isNaN(built.getTime())) return '';

  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((startOfDay(now) - startOfDay(built)) / 86_400_000);
  const time = `${built.getHours()}:${String(built.getMinutes()).padStart(2, '0')}`;

  if (daysAgo === 0) return `今日 ${time} に作成`;
  if (daysAgo === 1) return `昨日 ${time} に作成`;
  return `${built.getMonth() + 1}月${built.getDate()}日に作成`;
}

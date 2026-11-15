/**
 * API キーの、見た目だけの確かめと、隠した表示。
 * chrome.* を使わないので、Chrome の外でテストできる。
 */

/** 保存する前の、形だけの確かめ。本当に使えるかは、API に聞かないとわからない。 */
export const looksLikeApiKey = (value: string): boolean => value.trim().startsWith('sk-ant-');

/** どのキーが保存されているかを見分けられる分だけ出す。キーそのものは出さない。 */
export const maskApiKey = (key: string): string => `sk-ant-…${key.slice(-4)}`;

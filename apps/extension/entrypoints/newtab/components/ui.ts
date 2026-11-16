import type { CSSProperties } from "react";

export const btn: CSSProperties = {
  padding: "8px 16px",
  borderRadius: 4,
  border: "none",
  backgroundColor: "#0066cc",
  color: "white",
  cursor: "pointer",
  fontSize: 14,
};

/** 帯の中に置くボタン。帯の高さに合わせて、少し小さい。 */
export const headerBtn: CSSProperties = {
  ...btn,
  padding: "6px 12px",
  fontSize: 13,
  whiteSpace: "nowrap",
};

export const errorBox: CSSProperties = {
  background: "#fdeceb",
  border: "1px solid #f5c6cb",
  color: "#a02620",
  fontSize: 13,
};

import type { CSSProperties } from "react";

export const COLORS = {
  bg: "#090c12",
  bgElevated: "#111622",
  card: "rgba(20, 26, 39, 0.88)",
  border: "rgba(148, 163, 184, 0.18)",
  borderStrong: "rgba(148, 163, 184, 0.32)",
  text: "#f8fafc",
  muted: "#94a3b8",
  dim: "#64748b",
  teal: "#10b981",
  tealBg: "rgba(16, 185, 129, 0.14)",
  blue: "#3b82f6",
  blueBg: "rgba(59, 130, 246, 0.14)",
  amber: "#f59e0b",
  amberBg: "rgba(245, 158, 11, 0.14)",
  red: "#ef4444",
  redBg: "rgba(239, 68, 68, 0.16)",
  purple: "#a855f7",
};

export const FONT_SANS =
  '"PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';

export const FONT_MONO =
  '"Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace';

export const SCENE_WRAP: CSSProperties = {
  width: "100%",
  height: "100%",
  backgroundColor: COLORS.bg,
  color: COLORS.text,
  fontFamily: FONT_SANS,
  padding: "84px 120px",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  justifyContent: "space-between",
  position: "relative",
  overflow: "hidden",
};

export const BACKDROP_GRID: CSSProperties = {
  position: "absolute",
  inset: 0,
  backgroundImage:
    "linear-gradient(rgba(148,163,184,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.04) 1px, transparent 1px)",
  backgroundSize: "64px 64px",
  pointerEvents: "none",
};

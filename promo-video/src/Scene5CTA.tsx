import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { BACKDROP_GRID, COLORS, FONT_MONO, SCENE_WRAP } from "./theme";

export const Scene5CTA: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const logoSpring = spring({ frame, fps, config: { damping: 14, stiffness: 120 } });
  const repoSpring = spring({ frame: frame - 24, fps, config: { damping: 16, stiffness: 130 } });
  const cmdSpring = spring({ frame: frame - 46, fps, config: { damping: 16, stiffness: 130 } });

  return (
    <AbsoluteFill
      style={{
        ...SCENE_WRAP,
        justifyContent: "center",
        alignItems: "center",
        textAlign: "center",
        gap: 34,
      }}
    >
      <div style={BACKDROP_GRID} />
      <div
        style={{
          position: "absolute",
          width: 1100,
          height: 1100,
          borderRadius: "50%",
          background:
            "radial-gradient(circle, rgba(16,185,129,0.16) 0%, rgba(59,130,246,0.10) 38%, transparent 68%)",
          pointerEvents: "none",
        }}
      />

      {/* Brand lockup */}
      <div
        style={{
          zIndex: 1,
          opacity: logoSpring,
          transform: `scale(${interpolate(logoSpring, [0, 1], [0.92, 1])})`,
        }}
      >
        <div
          style={{
            display: "inline-block",
            padding: "8px 22px",
            borderRadius: 999,
            backgroundColor: COLORS.tealBg,
            border: "1px solid rgba(16,185,129,0.45)",
            color: "#6ee7b7",
            fontFamily: FONT_MONO,
            fontSize: 24,
            fontWeight: 700,
            marginBottom: 24,
          }}
        >
          OPEN SOURCE · ZERO DEPENDENCIES · MIT
        </div>
        <h1 style={{ margin: 0, fontSize: 112, fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1.05 }}>
          AGY FairPool
        </h1>
        <p style={{ margin: "22px 0 0", fontSize: 40, color: COLORS.muted }}>
          让家庭组拼车的每一份 0.01% 额度，都有据可查
        </p>
      </div>

      {/* GitHub Repo Pill */}
      <div
        style={{
          zIndex: 1,
          opacity: repoSpring,
          transform: `translateY(${interpolate(repoSpring, [0, 1], [24, 0])}px)`,
          padding: "20px 44px",
          borderRadius: 999,
          backgroundColor: "rgba(248, 250, 252, 0.96)",
          color: "#090c12",
          fontFamily: FONT_MONO,
          fontSize: 36,
          fontWeight: 800,
          letterSpacing: "-0.01em",
          boxShadow: "0 20px 60px rgba(16,185,129,0.22)",
        }}
      >
        github.com/WenChao22/agy-fairpool
      </div>

      {/* 30s Quickstart command */}
      <div
        style={{
          zIndex: 1,
          opacity: cmdSpring,
          transform: `translateY(${interpolate(cmdSpring, [0, 1], [20, 0])}px)`,
          padding: "22px 38px",
          borderRadius: 16,
          backgroundColor: "#05070b",
          border: `1.5px solid ${COLORS.borderStrong}`,
          fontFamily: FONT_MONO,
          fontSize: 26,
          color: "#cbd5e1",
        }}
      >
        <span style={{ color: COLORS.teal }}>$ </span>
        npm run demo &amp;&amp; npm run serve
        <span style={{ color: COLORS.dim, marginLeft: 20 }}># 30秒本地预览审计看板</span>
      </div>
    </AbsoluteFill>
  );
};

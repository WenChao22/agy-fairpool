import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { BACKDROP_GRID, COLORS, FONT_MONO, SCENE_WRAP } from "./theme";

export const Scene2Reveal: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const heroSpring = spring({ frame, fps, config: { damping: 15, stiffness: 130 } });

  const pillars = [
    {
      num: "0",
      label: "隐私越界",
      desc: "白名单仅采 Token 数字，绝不碰对话正文、代码与登录凭据",
      accent: COLORS.teal,
      delay: 18,
    },
    {
      num: "0",
      label: "中心服务器",
      desc: "私有 Git 仓库按成员分目录追加，无冲突、人人可本地复算",
      accent: COLORS.blue,
      delay: 32,
    },
    {
      num: "0",
      label: "第三方依赖",
      desc: "纯 Node.js 原生模块，源码 5 分钟审完，对齐 agy-powertools",
      accent: COLORS.purple,
      delay: 46,
    },
  ];

  const cmd = "node ./bin/agy-fairpool.mjs collect --member alice --sync";
  const typedLen = Math.floor(
    interpolate(frame, [62, 118], [0, cmd.length], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
  );
  const showOutput1 = frame >= 126;
  const showOutput2 = frame >= 142;
  const showOutput3 = frame >= 158;

  return (
    <AbsoluteFill style={SCENE_WRAP}>
      <div style={BACKDROP_GRID} />
      <div
        style={{
          position: "absolute",
          width: 960,
          height: 960,
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(16,185,129,0.16) 0%, transparent 65%)",
          top: -320,
          left: -180,
          pointerEvents: "none",
        }}
      />

      {/* Brand reveal */}
      <div
        style={{
          zIndex: 1,
          opacity: heroSpring,
          transform: `translateY(${interpolate(heroSpring, [0, 1], [32, 0])}px)`,
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 12,
            padding: "8px 20px",
            borderRadius: 999,
            backgroundColor: COLORS.tealBg,
            border: "1px solid rgba(16,185,129,0.4)",
            color: "#6ee7b7",
            fontFamily: FONT_MONO,
            fontSize: 22,
            fontWeight: 700,
            marginBottom: 18,
          }}
        >
          OPEN SOURCE · MIT LICENSE · CLI + IDE
        </div>
        <h1 style={{ margin: 0, fontSize: 96, fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1.08 }}>
          AGY FairPool
        </h1>
        <p style={{ margin: "14px 0 0", fontSize: 36, color: COLORS.muted }}>
          开源、透明、严格守恒的 Antigravity 家庭组公共账本
        </p>
      </div>

      {/* Three Zero Pillars */}
      <div style={{ zIndex: 1, display: "flex", gap: 28 }}>
        {pillars.map((p) => {
          const s = spring({ frame: frame - p.delay, fps, config: { damping: 16, stiffness: 140 } });
          return (
            <div
              key={p.label}
              style={{
                flex: 1,
                backgroundColor: COLORS.card,
                border: `1.5px solid ${COLORS.border}`,
                borderTop: `4px solid ${p.accent}`,
                borderRadius: 20,
                padding: "28px 30px",
                opacity: s,
                transform: `translateY(${interpolate(s, [0, 1], [30, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 14, marginBottom: 12 }}>
                <span style={{ fontFamily: FONT_MONO, fontSize: 60, fontWeight: 800, color: p.accent }}>{p.num}</span>
                <span style={{ fontSize: 34, fontWeight: 700 }}>{p.label}</span>
              </div>
              <div style={{ fontSize: 24, color: COLORS.muted, lineHeight: 1.45 }}>{p.desc}</div>
            </div>
          );
        })}
      </div>

      {/* Live Terminal Card */}
      <div
        style={{
          zIndex: 1,
          backgroundColor: "#05070b",
          border: `1.5px solid ${COLORS.borderStrong}`,
          borderRadius: 20,
          padding: "24px 32px",
          fontFamily: FONT_MONO,
          fontSize: 24,
          lineHeight: 1.65,
        }}
      >
        <div style={{ display: "flex", gap: 10, marginBottom: 14 }}>
          <span style={{ width: 13, height: 13, borderRadius: "50%", backgroundColor: "#ef4444" }} />
          <span style={{ width: 13, height: 13, borderRadius: "50%", backgroundColor: "#f59e0b" }} />
          <span style={{ width: 13, height: 13, borderRadius: "50%", backgroundColor: "#10b981" }} />
          <span style={{ marginLeft: 12, fontSize: 18, color: COLORS.dim }}>terminal · passive zero-risk collection</span>
        </div>
        <div>
          <span style={{ color: COLORS.teal }}>$ </span>
          <span style={{ color: COLORS.text }}>{cmd.slice(0, typedLen)}</span>
          {typedLen < cmd.length && (
            <span style={{ display: "inline-block", width: 12, height: 26, backgroundColor: COLORS.teal, verticalAlign: "middle", marginLeft: 4 }} />
          )}
        </div>
        {showOutput1 && (
          <div style={{ color: COLORS.muted }}>
            [scan] CLI + IDE transcripts → +24 sanitized events (0 prompts, 0 tokens leaked)
          </div>
        )}
        {showOutput2 && (
          <div style={{ color: "#93c5fd" }}>
            [witness] passive cache → google:5h 88.2427% · claude:weekly 99.3151% (no forceRefresh)
          </div>
        )}
        {showOutput3 && (
          <div style={{ color: COLORS.teal, fontWeight: 700 }}>
            [sync] ✓ appended ledger/members/alice/usage-2026-12-05.jsonl & pushed cleanly
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

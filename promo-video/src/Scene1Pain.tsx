import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { BACKDROP_GRID, COLORS, FONT_MONO, SCENE_WRAP } from "./theme";

export const Scene1Pain: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const titleSpring = spring({ frame, fps, config: { damping: 16, stiffness: 120 } });
  const titleY = interpolate(titleSpring, [0, 1], [40, 0]);

  // Rapid shared pool drain animation: 100.0000% -> 12.4820%
  const drainProgress = interpolate(frame, [24, 130], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.22, 1, 0.36, 1),
  });
  const remainingPct = 100 - drainProgress * 87.518;
  const isCritical = remainingPct < 25;

  const badgeSpring = spring({ frame: frame - 85, fps, config: { damping: 14, stiffness: 160 } });
  const members = [
    { name: "Alice", quote: "我今天只问了 3 个问题…", delay: 45 },
    { name: "Bob", quote: "我也没怎么跑 Agent 啊？", delay: 62 },
    { name: "Charlie", quote: "Google 后台看不到明细…", delay: 79 },
  ];

  return (
    <AbsoluteFill style={SCENE_WRAP}>
      <div style={BACKDROP_GRID} />
      <div
        style={{
          position: "absolute",
          width: 900,
          height: 900,
          borderRadius: "50%",
          background: isCritical
            ? "radial-gradient(circle, rgba(239,68,68,0.18) 0%, transparent 65%)"
            : "radial-gradient(circle, rgba(59,130,246,0.16) 0%, transparent 65%)",
          top: -280,
          right: -180,
          pointerEvents: "none",
        }}
      />

      {/* Top headline */}
      <div style={{ zIndex: 1, opacity: titleSpring, transform: `translateY(${titleY}px)` }}>
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 12,
            padding: "8px 20px",
            borderRadius: 999,
            backgroundColor: COLORS.redBg,
            border: "1px solid rgba(239,68,68,0.38)",
            color: "#fca5a5",
            fontSize: 24,
            fontWeight: 600,
            marginBottom: 24,
          }}
        >
          <span>Google One 家庭组拼车痛点</span>
        </div>
        <h1 style={{ margin: 0, fontSize: 92, fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1.12 }}>
          一个共享水池，爆表了怪谁？
        </h1>
        <p style={{ margin: "20px 0 0", fontSize: 36, color: COLORS.muted, fontWeight: 400 }}>
          全车共用同一份 Antigravity 额度 · 官方不提供成员明细与单人上限
        </p>
      </div>

      {/* Central giant quota gauge */}
      <div
        style={{
          zIndex: 1,
          backgroundColor: COLORS.card,
          border: `1.5px solid ${isCritical ? "rgba(239,68,68,0.55)" : COLORS.borderStrong}`,
          borderRadius: 24,
          padding: "36px 44px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 22 }}>
          <div style={{ fontSize: 30, color: COLORS.muted, fontWeight: 600 }}>
            Antigravity 共享周配额池（全员同一读数）
          </div>
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 64,
              fontWeight: 800,
              fontVariantNumeric: "tabular-nums",
              color: isCritical ? COLORS.red : COLORS.text,
            }}
          >
            {remainingPct.toFixed(4)}%
          </div>
        </div>

        <div
          style={{
            height: 36,
            width: "100%",
            borderRadius: 999,
            backgroundColor: "rgba(148,163,184,0.14)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              height: "100%",
              width: `${Math.max(2, remainingPct)}%`,
              borderRadius: 999,
              background: isCritical
                ? "linear-gradient(90deg, #dc2626, #f97316)"
                : "linear-gradient(90deg, #2563eb, #10b981)",
            }}
          />
        </div>

        {/* Confusion quotes row */}
        <div style={{ display: "flex", gap: 24, marginTop: 30 }}>
          {members.map((m) => {
            const s = spring({ frame: frame - m.delay, fps, config: { damping: 16, stiffness: 140 } });
            return (
              <div
                key={m.name}
                style={{
                  flex: 1,
                  padding: "20px 24px",
                  borderRadius: 16,
                  backgroundColor: "rgba(15, 23, 42, 0.85)",
                  border: `1px solid ${COLORS.border}`,
                  opacity: s,
                  transform: `translateY(${interpolate(s, [0, 1], [24, 0])}px)`,
                }}
              >
                <div style={{ fontSize: 22, fontFamily: FONT_MONO, color: COLORS.blue, fontWeight: 700, marginBottom: 8 }}>
                  @{m.name}
                </div>
                <div style={{ fontSize: 26, color: COLORS.text }}>{m.quote}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom punchline */}
      <div
        style={{
          zIndex: 1,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          opacity: badgeSpring,
          transform: `translateY(${interpolate(badgeSpring, [0, 1], [16, 0])}px)`,
        }}
      >
        <div style={{ fontSize: 32, color: "#fca5a5", fontWeight: 600 }}>
          不能监控别人电脑，又怕暗箱改账 —— 公平怎么算？
        </div>
        <div style={{ fontFamily: FONT_MONO, fontSize: 24, color: COLORS.dim }}>01 / THE PROBLEM</div>
      </div>
    </AbsoluteFill>
  );
};

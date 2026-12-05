import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { BACKDROP_GRID, COLORS, FONT_MONO, SCENE_WRAP } from "./theme";

export const Scene4AntiCheat: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const headerSpring = spring({ frame, fps, config: { damping: 16, stiffness: 130 } });

  const cards = [
    {
      index: "01",
      badge: "EXCESS STRIPPED · 防背锅",
      badgeColor: COLORS.teal,
      badgeBg: COLORS.tealBg,
      title: "暗管超额自动剥离，诚实上报者绝不买单",
      detail: "窗口实掉 2.00% · Alice 上报解释 0.40% → 只记 Alice 0.40% [OK]，超额 1.60% 剥离进组级黑洞；跨窗延迟自动抵消不误报。",
      metric: "Alice: 0.40% [OK]",
      delay: 18,
    },
    {
      index: "02",
      badge: "UNDERREPORT SUSPECT · 4.00x",
      badgeColor: COLORS.red,
      badgeBg: COLORS.redBg,
      title: "改脚本少报 75%？单人校准系数直接抓现行",
      detail: "3 人以上车队用群组中位数做 1.0x 基准：Alice 1.00x · Bob 1.00x · Charlie 飙升至 4.00x 立刻标红；2 人组仅报差异防反向陷害。",
      metric: "Charlie: 4.00x [ALERT]",
      delay: 64,
    },
    {
      index: "03",
      badge: "BYTE-PREFIX + CONSENSUS",
      badgeColor: COLORS.blue,
      badgeBg: COLORS.blueBg,
      title: "Git 严格字节前缀防篡改 + 多方见证防投毒",
      detail: "CI 校验旧日志逐字节不可删改或中插；双票冲突直接隔离、单方伪造低水位自动回溯剔除，永不锁死全车总消耗。",
      metric: "14 / 14 攻防单测 PASS",
      delay: 110,
    },
  ];

  return (
    <AbsoluteFill style={SCENE_WRAP}>
      <div style={BACKDROP_GRID} />
      <div
        style={{
          position: "absolute",
          width: 820,
          height: 820,
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(239,68,68,0.14) 0%, transparent 65%)",
          bottom: -260,
          right: -120,
          pointerEvents: "none",
        }}
      />

      {/* Header */}
      <div style={{ zIndex: 1, opacity: headerSpring, transform: `translateY(${interpolate(headerSpring, [0, 1], [28, 0])}px)` }}>
        <div style={{ fontFamily: FONT_MONO, fontSize: 22, color: "#fca5a5", fontWeight: 700, marginBottom: 12 }}>
          RED-TEAM HARDENED · ANTI-CHEAT & ANTI-FRAMING
        </div>
        <h2 style={{ margin: 0, fontSize: 78, fontWeight: 800, letterSpacing: "-0.025em" }}>
          不监控电脑，照样把小动作照得明明白白
        </h2>
      </div>

      {/* 3 Audit Cards */}
      <div style={{ zIndex: 1, display: "flex", flexDirection: "column", gap: 26 }}>
        {cards.map((c) => {
          const s = spring({ frame: frame - c.delay, fps, config: { damping: 16, stiffness: 135 } });
          return (
            <div
              key={c.index}
              style={{
                backgroundColor: COLORS.card,
                border: `1.5px solid ${COLORS.borderStrong}`,
                borderLeft: `6px solid ${c.badgeColor}`,
                borderRadius: 20,
                padding: "26px 34px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 32,
                opacity: s,
                transform: `translateX(${interpolate(s, [0, 1], [-48, 0])}px)`,
              }}
            >
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 10 }}>
                  <span style={{ fontFamily: FONT_MONO, fontSize: 22, color: COLORS.dim, fontWeight: 700 }}>{c.index}</span>
                  <span
                    style={{
                      padding: "4px 14px",
                      borderRadius: 999,
                      backgroundColor: c.badgeBg,
                      color: c.badgeColor,
                      fontFamily: FONT_MONO,
                      fontSize: 19,
                      fontWeight: 700,
                    }}
                  >
                    {c.badge}
                  </span>
                </div>
                <div style={{ fontSize: 34, fontWeight: 700, marginBottom: 8 }}>{c.title}</div>
                <div style={{ fontSize: 22, color: COLORS.muted, lineHeight: 1.45 }}>{c.detail}</div>
              </div>

              <div
                style={{
                  minWidth: 320,
                  textAlign: "right",
                  fontFamily: FONT_MONO,
                  fontSize: 26,
                  fontWeight: 800,
                  color: c.badgeColor,
                  padding: "16px 22px",
                  borderRadius: 14,
                  backgroundColor: "rgba(9, 12, 18, 0.72)",
                  border: `1px solid ${COLORS.border}`,
                }}
              >
                {c.metric}
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer note */}
      <div style={{ zIndex: 1, display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 24, color: COLORS.dim }}>
        <span>经独立红队审计迭代 · 所有边界透明写入开源文档</span>
        <span style={{ fontFamily: FONT_MONO }}>04 / ANTI-CHEAT</span>
      </div>
    </AbsoluteFill>
  );
};

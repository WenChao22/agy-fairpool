import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { BACKDROP_GRID, COLORS, FONT_MONO, SCENE_WRAP } from "./theme";

const POINTS = [
  { x: 60, y: 24, label: "100.00%", mode: "start" },
  { x: 240, y: 74, label: "93.67%", mode: "alice" },
  { x: 420, y: 120, label: "88.20%", mode: "bob" },
  { x: 600, y: 158, label: "83.61%", mode: "shared" },
  { x: 780, y: 214, label: "75.22%", mode: "excess" },
  { x: 960, y: 262, label: "69.42%", mode: "blackhole" },
];

export const Scene3Conservation: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const headerSpring = spring({ frame, fps, config: { damping: 16, stiffness: 130 } });
  const drawProgress = interpolate(frame, [20, 145], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.25, 0.9, 0.35, 1),
  });

  const barSpring = spring({ frame: frame - 105, fps, config: { damping: 18, stiffness: 110 } });

  const segs = [
    { label: "Alice", pct: 9.39, share: 30.71, color: COLORS.blue },
    { label: "Bob", pct: 7.0, share: 22.89, color: COLORS.teal },
    { label: "Charlie", pct: 2.11, share: 6.89, color: COLORS.amber },
    { label: "未认领黑洞", pct: 12.08, share: 39.51, color: COLORS.red },
  ];

  const polylineStr = POINTS.map((p) => `${p.x},${p.y}`).join(" ");
  const totalLen = 1100;

  return (
    <AbsoluteFill style={SCENE_WRAP}>
      <div style={BACKDROP_GRID} />

      {/* Headline + Conservation Identity Banner */}
      <div style={{ zIndex: 1, opacity: headerSpring, transform: `translateY(${interpolate(headerSpring, [0, 1], [28, 0])}px)` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
          <h2 style={{ margin: 0, fontSize: 72, fontWeight: 800, letterSpacing: "-0.02em" }}>
            Google 给定总降幅 · 整数微单位严格守恒
          </h2>
          <span
            style={{
              padding: "10px 22px",
              borderRadius: 999,
              backgroundColor: COLORS.tealBg,
              border: "1.5px solid rgba(16,185,129,0.5)",
              color: "#6ee7b7",
              fontFamily: FONT_MONO,
              fontSize: 24,
              fontWeight: 800,
            }}
          >
            CONSERVATION PASS
          </span>
        </div>

        <div
          style={{
            padding: "22px 32px",
            borderRadius: 16,
            backgroundColor: COLORS.tealBg,
            border: "1.5px solid rgba(16,185,129,0.38)",
            fontFamily: FONT_MONO,
            fontSize: 32,
            fontWeight: 700,
            color: "#d1fae5",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>Σ 成员归属 (18.50%) + 未认领黑洞 (12.08%) === Google 给定降幅 (30.58%)</span>
          <span style={{ fontSize: 22, color: "#6ee7b7" }}>误差 0.000000%</span>
        </div>
      </div>

      {/* Animated Shared Pool Curve */}
      <div
        style={{
          zIndex: 1,
          backgroundColor: COLORS.card,
          border: `1.5px solid ${COLORS.borderStrong}`,
          borderRadius: 24,
          padding: "28px 36px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14, fontSize: 24, color: COLORS.muted }}>
          <span>共享池余额实测曲线（多方见证共识 · 防反弹单调检查点）</span>
          <span style={{ fontFamily: FONT_MONO }}>google:weekly · Cycle #1</span>
        </div>

        <svg viewBox="0 -18 1020 326" width="100%" height="296">
          {/* Shaded episode bands */}
          <rect x="60" y="16" width="180" height="256" fill="rgba(59,130,246,0.12)" opacity={drawProgress > 0.15 ? 1 : 0} />
          <rect x="240" y="16" width="180" height="256" fill="rgba(16,185,129,0.12)" opacity={drawProgress > 0.35 ? 1 : 0} />
          <rect x="420" y="16" width="180" height="256" fill="rgba(245,158,11,0.14)" opacity={drawProgress > 0.55 ? 1 : 0} />
          <rect x="600" y="16" width="180" height="256" fill="rgba(239,68,68,0.16)" opacity={drawProgress > 0.72 ? 1 : 0} />
          <rect x="780" y="16" width="180" height="256" fill="rgba(239,68,68,0.24)" opacity={drawProgress > 0.88 ? 1 : 0} />

          {/* Grid lines */}
          {[24, 104, 184, 264].map((y, idx) => (
            <g key={y}>
              <line x1="60" y1={y} x2="960" y2={y} stroke="rgba(148,163,184,0.18)" strokeDasharray="6 6" />
              <text x="48" y={y + 6} textAnchor="end" fill="#64748b" fontSize="18" fontFamily={FONT_MONO}>
                {["100%", "90%", "80%", "70%"][idx]}
              </text>
            </g>
          ))}

          {/* Animated curve */}
          <polyline
            fill="none"
            stroke="#f8fafc"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polylineStr}
            strokeDasharray={totalLen}
            strokeDashoffset={totalLen * (1 - drawProgress)}
          />

          {/* Checkpoints */}
          {POINTS.map((p, idx) => {
            const appear = drawProgress >= idx / (POINTS.length - 1);
            return (
              <g key={p.x} opacity={appear ? 1 : 0}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="8"
                  fill={idx >= 4 ? COLORS.red : COLORS.teal}
                  stroke="#090c12"
                  strokeWidth="3"
                />
                <text
                  x={p.x}
                  y={p.y - 16}
                  textAnchor="middle"
                  fill="#e2e8f0"
                  fontSize="18"
                  fontWeight="700"
                  fontFamily={FONT_MONO}
                >
                  {p.label}
                </text>
              </g>
            );
          })}

          {/* Episode captions */}
          <text x="150" y="294" textAnchor="middle" fill="#93c5fd" fontSize="18">Alice 单人上报</text>
          <text x="330" y="294" textAnchor="middle" fill="#6ee7b7" fontSize="18">Bob 单人上报</text>
          <text x="510" y="294" textAnchor="middle" fill="#fcd34d" fontSize="18">并发官方价表分摊</text>
          <text x="690" y="294" textAnchor="middle" fill="#fca5a5" fontSize="18">超额剥离防背锅</text>
          <text x="870" y="294" textAnchor="middle" fill="#f87171" fontSize="18" fontWeight="700">离线黑洞 5.80%</text>
        </svg>
      </div>

      {/* Stacked Allocation Bar */}
      <div style={{ zIndex: 1 }}>
        <div
          style={{
            display: "flex",
            height: 52,
            borderRadius: 14,
            overflow: "hidden",
            backgroundColor: "rgba(148,163,184,0.12)",
            marginBottom: 18,
          }}
        >
          {segs.map((s) => (
            <div
              key={s.label}
              style={{
                width: `${s.share * barSpring}%`,
                backgroundColor: s.color,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: FONT_MONO,
                fontSize: 22,
                fontWeight: 700,
                color: "#fff",
                whiteSpace: "nowrap",
                overflow: "hidden",
              }}
            >
              {s.share > 15 ? `${s.label} ${s.pct.toFixed(2)}%` : ""}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, fontFamily: FONT_MONO }}>
          {segs.map((s) => (
            <div key={s.label} style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: s.color }} />
              <span style={{ color: COLORS.muted }}>{s.label}:</span>
              <strong style={{ color: COLORS.text }}>{s.pct.toFixed(2)}%</strong>
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};

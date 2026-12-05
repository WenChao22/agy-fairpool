---
title: "feat: 新增基于 Remotion 的 36 秒 1080p 开源发布宣传片工程"
topic: "宣传视频"
type: "feat"
depth: "L4"
files: [".gitignore", "promo-video/.gitignore", "promo-video/.prettierrc", "promo-video/README.md", "promo-video/eslint.config.mjs", "promo-video/package-lock.json", "promo-video/package.json", "promo-video/remotion.config.ts", "promo-video/src/Composition.tsx", "promo-video/src/PromoVideo.tsx", "promo-video/src/Root.tsx", "promo-video/src/Scene1Pain.tsx", "promo-video/src/Scene2Reveal.tsx", "promo-video/src/Scene3Conservation.tsx", "promo-video/src/Scene4AntiCheat.tsx", "promo-video/src/Scene5CTA.tsx", "promo-video/src/index.ts", "promo-video/src/theme.ts", "promo-video/tsconfig.json"]
tags: ["remotion", "promo-video", "launch-video", "1080p"]
adr: ""
experiment: ""
session: "agy:e73cd77f-848f-4fef-bdbd-e5e1f4fd1bec"
---

## L2 决策

### 背景与目标

项目已开源发布至 `https://github.com/WenChao22/agy-fairpool`，需要一部 30~45 秒 16:9 横屏宣传视频，清晰展示 Google One 家庭组拼车痛点、AGY FairPool 的零依赖/零隐私/无中心架构、严格守恒公式与三大防作弊机制。

### D1：视频技术栈与隔离目录

- **选择**：安装官方 `remotion-dev/skills` 并在独立子目录 `promo-video/` 搭建 Remotion 4.0.548 + `@remotion/transitions` 工程；根目录 `.gitignore` 忽略 `promo-video/node_modules/` 与 `promo-video/out/`。
- **理由**：代码化矢量渲染可保证中文、6 位小数、终端命令与 SVG 配额曲线 100% 锐利无糊字；独立子目录隔离保证主项目根 `package.json` 维持 100% 零第三方依赖的可信承诺。
- **否决**：在主项目根 `package.json` 安装 Remotion → 破坏主项目零依赖与 5 分钟源码可审计原则。
- **否决**：仅用 `ppt-master` 或纯 AI 文生视频 → 用户明确选择 Remotion 动效路线，且纯 AI 视频无法稳定渲染清晰中文 UI 与公式数字。

### D2：5 幕 36 秒节奏与版式设计

- **选择**：1920×1080 @ 30fps 共 1080 帧（36.0 秒），使用 `TransitionSeries` 15 帧淡入淡出衔接 5 幕：`Scene1Pain`（180 帧共享水池急速耗尽痛点）→ `Scene2Reveal`（210 帧三零架构 + 终端打字）→ `Scene3Conservation`（255 帧整数微单位守恒等式 + 动态 SVG 曲线与堆叠条）→ `Scene4AntiCheat`（255 帧暗管剥离/4.00x 少报/Git 字节前缀防篡改）→ `Scene5CTA`（240 帧 GitHub 仓库与 30 秒本地体验命令）。
- **理由**：遵循 `remotion-create/video-layout.md`（每幕单一焦点、大安全边距与高对比度字号），避免把视频做成拥挤网页。

## L3 过程

1. **脚手架与依赖**：执行 `npx --yes skills add remotion-dev/skills -y -g` 安装 14 个官方 Remotion Skill；执行 `npx --yes create-video@latest --yes --blank --no-tailwind promo-video` 与 `npx remotion add @remotion/transitions`。
2. **首轮渲染与视觉抽帧质检**：
   - `npx tsc --noEmit` 退出码 `0`。
   - 渲染 5 幕关键帧（`--frames=120,315,520,780,990`）与完整视频 `out/agy-fairpool-promo.mp4`（3.9 MB）。
   - 视觉质检子代理逐帧检查发现：`element-520.png`（Scene 3）左上角 SVG 标签 `100.00%` 顶部被 `viewBox="0 0 1020 300"` 轻度裁切；`element-780.png`（Scene 4）卡片 01 第二行出现单字孤行。
3. **修复与复检**：
   - 调整 `Scene3Conservation.tsx` 为 `viewBox="0 -18 1020 326"`，`Scene4AntiCheat.tsx` 卡片正文调为 `22px`。
   - 重新渲染 `520,780` 关键帧与最终版 `out/agy-fairpool-promo.mp4`（1080/1080 帧，3.9 MB，退出码 `0`）；视觉质检复核 `element-520.png` 与 `element-780.png` 全部 PASS。
4. **未验证边界**：未附加旁白或背景音乐（纯无声动效宣传片，后续如需可配 Gemini TTS 旁白）；未在本机媒体播放器人工回放完整 36 秒动态流畅度（仅通过 5 幕关键帧静态质检）。

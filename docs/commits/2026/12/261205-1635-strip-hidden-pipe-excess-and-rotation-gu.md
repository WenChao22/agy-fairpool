---
title: "fix: 剥离暗管超额残差防止诚实上报者背锅并补齐等长日志轮换检测"
topic: "共享配额对账"
type: "fix"
depth: "L4"
files: ["dashboard/index.html", "src/reconcile.mjs", "src/schema.mjs", "src/transcript-scanner.mjs", "tests/reconcile.test.mjs", "tests/scanner.test.mjs"]
tags: ["anti-cheat", "theorem-3", "excess-residual", "lag-credit", "log-rotation"]
adr: ""
experiment: ""
session: "agy:e73cd77f-848f-4fef-bdbd-e5e1f4fd1bec"
---

## L2 决策

### 背景与目标

在第二轮针对“定理 3（暗管偷跑不可辨识）”的独立逻辑推演（`pi + magpie/codex/gpt-6.2-astra:high`）中发现：若某 5 分钟窗口内池子实掉 `2.00%`，诚实成员 Alice 如实上报 `0.40%`，而另一名保持心跳在线的成员在第二台设备暗管偷刷 `1.60%`，旧版 `reconcileLedger` 会把整笔 `2.00%` 全记在唯一上报者 Alice 名下，并将被抬高的单次费率写入 Alice 的校准样本，导致诚实人既多付账又面临误标红风险。此外，`transcript-scanner.mjs` 游标仅比对 `byteOffset === stat.size`，存在等长日志替换时静默跳过的边界缺陷（P2 #18）。

目标是：① 防止唯一或在线上报者替暗管超额消耗买单；② 引入有符号跨窗延迟抵消，避免正常 API 延迟入账被误剥离为黑洞；③ 补齐等长日志轮换检测。

### D1：超额未解释降幅的处理策略

- **选择**：在 `src/reconcile.mjs` 中改为两遍扫描——先用周期内全覆盖单人窗口的“各成员中位数之中位数”估计组级参考燃耗率 `groupRefBurnRate`（要求至少 3 个样本，避免冷启动误剥离）；当单窗口实掉 `actualDropFrac > lagAdjustedExpectedFrac * excess_strip_multiplier`（默认 `2.0x`）且超额不少于 `min_excess_strip_drop`（默认 `0.50%`）时，仅将可合理解释的 `explainedMicro` 归属上报者，其余 `strippedExcessMicro` 剥离进 `unattributed_drop` 并发出组级告警 `EXCESS_UNEXPLAINED_DROP`（事件模式记为 `excess_stripped`）。
- **理由**：严格守恒（`explained + stripped === delta`）不变，同时切断“老实上报反而替暗管背锅”的负向激励；个人校准仅在成员自身初步中位数持续高于阈值时保留该样本，从而既保护偶遭暗管波及的诚实成员，又能继续捕获长期打折少报的作弊者（如 3 人演示中 Charlie 仍被判 `4x [ALERT]`）。
- **否决**：把窗口全部降幅继续记给唯一上报者、仅在 UI 改文案提醒 → 诚实成员账单仍会直接变贵且个人校准仍可能被污染。
- **否决**：对单窗口直接按零容忍 `1.0x` 截断超额 → 现实模型费率存在 ±30%~40% 波动，过低阈值会把正常负载误拆成假黑洞。

### D2：有符号跨窗延迟抵消

- **选择**：维护跨相邻掉额窗口的 `prevLagCreditFraction = max(0, expectedDropFrac - actualDropFrac)`（上限 `0.10`），在下一窗口计算 `lagAdjustedExpectedFrac = expectedDropFrac + prevLagCreditFraction`。
- **理由**：当 API 扣费延迟跨过 5 分钟桶边界时，上一窗产生负残差（干了活未扣额）、下一窗补扣产生等量正残差；有符号抵消后不会被误判为暗管超额。
- **否决**：逐窗仅截断正残差 → 一次正常延迟入账就会制造一笔假黑洞。

### D3：等长日志轮换检测

- **选择**：在 `src/transcript-scanner.mjs` 的本地游标中新增 `headSig`（文件前 256 字节 SHA-256 前 16 位）；只要 `headSig` 变化即判定文件被替换并从偏移 `0` 重扫（依赖下游 `(member, source, conv_hash, step)` 去重保证幂等）。
- **理由**：实现简单、跨 Windows/macOS/Linux 无需依赖不稳定 inode，可立即识别等长截断重写。
- **否决**：仅依赖 `stat.mtimeMs` → 正常追加也会改 `mtimeMs`，无法区分追加与等长替换。

## L3 过程

1. **逻辑审视**：查阅 `pi + gpt-6.2-astra` 针对定理 3 的推演结论（`pi-astra-theorem3.md`）并核查 Google One 官方文档（确认消费级家庭组无按成员拆分的官方用量明细或单人限额，仅企业版 Gemini Enterprise 提供 `Limit any single-user's quota`）。
2. **实现改动**：
   - `src/schema.mjs`：在 `defaultLedgerConfig().reconciliation` 新增 `excess_strip_multiplier: 2.0` 与 `min_excess_strip_drop: 0.005`。
   - `src/reconcile.mjs`：将掉额窗口改为先收集再按组级参考燃耗率 + 跨窗有符号延迟抵消归属，支持 `excess_stripped` 模式与 `EXCESS_UNEXPLAINED_DROP` 组级告警。
   - `src/transcript-scanner.mjs`：新增 `computeFileHeadSig` 并在游标中记录 `headSig`。
   - `dashboard/index.html`：为 `excess_stripped` 增加红色底纹高亮与「超额剥离(防背锅)」徽章及剥离明细展示。
3. **回归验证与结果**：
   - `node --test tests/*.test.mjs` → 退出码 `0`，`tests 14, pass 14, fail 0`。新增 `Theorem 3 defense` 用例验证：Bob 的延迟入账窗口（Ep5+Ep6）未被误剥离，Alice 上报 `0.40%` 时混入的 `1.60%` 暗管降幅被精准剥离为 `unattributed_drop = 0.016`，Alice 仅承担 `0.40%` 且保持 `trust_status: 'ok'`、无人被误判 `UNDERREPORT_SUSPECT`；新增等长替换用例验证 `ideLog` 等长重写后被重扫出 `step: 9`。
   - `node ./bin/agy-fairpool.mjs demo` → 退出码 `0`，`Given Pool Drop: 30.58%`，`Conservation: PASS | Members 18.50% + Unattributed 12.08% = 30.58%`，Charlie 仍触发 `UNDERREPORT_SUSPECT (cal=4x)` 与离线黑洞告警。
4. **未验证边界**：跨多窗口长尾延迟（超过 1 个结算窗）及真实多人家庭组线上波动尚待实车数据校准。

---
title: "feat: 构建开源零服务器共享配额守恒对账系统并完成首轮红队加固"
topic: "共享配额对账"
type: "feat"
depth: "L4"
files: [".github/CODEOWNERS", ".github/workflows/reconcile.yml", ".gitignore", "README.md", "bin/agy-fairpool.mjs", "dashboard/index.html", "package.json", "src/collector.mjs", "src/quota-fetch.mjs", "src/reconcile.mjs", "src/schema.mjs", "src/serve.mjs", "src/simulate.mjs", "src/sync.mjs", "src/transcript-scanner.mjs", "src/weights.mjs", "tests/reconcile.test.mjs", "tests/scanner.test.mjs", "tests/verify-ledger.test.mjs"]
tags: ["antigravity", "google-one", "fair-share", "conservation", "anti-cheat", "agy-powertools"]
adr: ""
experiment: ""
session: "agy:e73cd77f-848f-4fef-bdbd-e5e1f4fd1bec"
---

## L2 决策

### 背景与目标

Google One / Gemini One 家庭组拼车场景下，所有成员使用各自 Google 账号访问 Antigravity（CLI 与 IDE），但共享同一个配额池，Google 官方未向家长提供按成员拆分的用量查询 API。目标是在**不监控对方电脑、不收集聊天正文/代码/OAuth 凭据**的前提下，构建一套全开源、零第三方依赖、数据严格守恒且可由任意成员离线复算的对账与防作弊工具，并经独立红队审计堵住高危作弊与陷害漏洞。

### D1：账本架构与部署形态

- **选择**：无中心服务器的私有 Git 仓库追加账本（每人仅写入 `members/<id>/` 与 `witnesses/<id>/`）+ GitHub Actions 自动验账构建 + 单页零依赖静态看板（`dashboard/index.html`）。
- **理由**：消除对单方（车主）后端数据库的信任依赖；每人写独立命名空间天然无 Git 合并冲突；任何成员拉取仓库即可在本地用纯函数 `reconcile` 一键复现账单；零服务器成本。
- **否决**：自建中心服务端（Node/Python + SQLite）或 Serverless（Cloudflare Workers + D1）→ 需运维中心库，且难以向车友证明服务端未暗箱改账；用户明确选择无中心私有 Git 仓库方案。
- **否决**：由车主集中托管所有成员 OAuth Token 轮询 → AGY OAuth Token 非只读权限，成员心理与安全门槛高，且共享池接口本身不拆分个人明细。
- **成立条件**：仓库侧须在 GitHub 上为 `main` 开启分支保护（禁止普通成员直推与强推、强制 PR 过 CI 与 `.github/CODEOWNERS` 审批），否则防越权退化为事后告警。

### D2：核心分账数学模型（严格守恒）

- **选择**：以 Google 共享池真实剩余比例降幅 $\Delta Q_{\text{given}}$ 为唯一硬总量，内部全部使用整数微单位（$100\% = 1{,}000{,}000$）运算：无人上报记为独立「未认领黑洞」；单人上报全额归属该成员；多人并发按公开单价权重用最大余数法瓜分；严格满足 $\sum_i Q_i + Q_{\text{未认领}} + Q_{\text{阈值残差}} \equiv Q_{\text{given}}$。
- **理由**：用户明确要求总额度变化必须严格给定且守恒；整数微单位 + 最大余数法杜绝浮点舍入漂移；绝不把无人认领的消耗平摊给无辜成员。
- **否决**：按各成员本地 Token 独立估算美元后直接相加作为总消耗 → 无法与 Google 真实扣额对齐，且改小本地上报即可直接少算账。

### D3：额度监控与计权参照 `agy-powertools`

- **选择**：额度读取采用四层被动优先顺序（本机回环 `language_server` 被动缓存 → `agy-powertools/accounts.json` → `agy-hud-quota-cache.json` → 云端 PA 接口 `retrieveUserQuotaSummary` + `fetchAvailableModels` 合并），后台绝不传 `forceRefresh: true`；权重直接复用 `agy-powertools/lib/pricing.mjs` 官方 API 单价表（`input : cache : output = 1 : 0.05 : 5`）及未收录新模型兜底策略；对账周期按 `resetTime - 7d/5h` 裁剪并保留单调下行检查点。
- **理由**：用户明确指定参照开源项目 `agy-powertools` 提升可信度；本机实测表明 `retrieveUserQuotaSummary` 仅返回部分池（如 `claude`），必须合并 `fetchAvailableModels` 才能读全 `google` 池（精确到 6 位小数）；被动缓存读取避免触发 Google 限流风控。
- **否决**：仅调用 `retrieveUserQuotaSummary` → 本机实测漏掉 `google` 池；自造经验权重倍率（最初草稿为 `1 : 0.12 : 4.5`）→ 缺乏官方价表依据且误差更大。

### D4：首轮红队审计后的反作弊与防陷害加固

- **选择**：
  1. `src/sync.mjs` 从 Git 仓库根解析账本子目录前缀，并对已存在 JSONL 做**严格字节前缀比对**（拦截删除、改写及历史中间插行）；`strictMemberOnly` 禁止非成员账本路径改动；`syncLedgerRepo` 检测到无关已暂存文件时直接中止。
  2. `src/reconcile.mjs` 强制固定名册拒收陌生 ID；双票见证冲突直接隔离不锁死 `runningMinMicro`；单票低值异常若被后续多方共识证伪则回溯剔除并发 `OUTLIER_WITNESS_REJECTED`。
  3. 他人离线或长间隔窗口下的单人上报标记为 `solo_partial_coverage` 并排除出个人校准；2 人组因无第三方多数基准，取消单方红牌，改为中性 `CALIBRATION_DIVERGENCE` 警告；样本不足标为 `insufficient_data`。
  4. `src/quota-fetch.mjs` 强制回环地址校验（防向非本机泄漏 LS CSRF token），校验缓存时间戳拒绝未来/过期缓存；`dashboard/index.html` 全量转义防 DOM/SVG 注入并按 `cycle_index` 过滤告警。
- **理由**：独立红队审计（`pi + magpie/codex/gpt-6.2-astra:high`）实证了 4 个 P0 与多项 P1 漏洞：生产目录 `repo/ledger/` 下正则漏检、两票取小 + 单调锁定可被单人低值投毒锁死全周期总消耗、2 人组取低值基准可被坏人虚报 3 倍 Token 反向陷害诚实队友。
- **否决**：维持两票取小值与 2 人组 `min` 校准基准 → 坏人可通过一次低值快照或虚报 Token 破坏整本账或陷害无辜成员。
- **已知边界（未解决的物理天花板）**：纯本机脚本在数学上无法单次唯一辨识“挂心跳装在线 + 第二台未装插件设备暗管偷跑”（仅能 100% 暴露黑洞总量），也无法防御过半数成员串通。

## L3 过程

1. **真实数据结构核查**：
   - 检查本机 `agy-hud` 与 `antigravity-cli-statusline` 源码，确认 Antigravity CLI（`~/.gemini/antigravity-cli/brain`）与 Antigravity IDE（`~/.gemini/antigravity/brain`）共享完全一致的 `.system_generated/logs/transcript.jsonl` 结构（`PLANNER_RESPONSE` 含 `created_at`、`model`、`input_tokens`、`cache_read_tokens`、`output_tokens`、`step_index`）。
   - 本机实测调用 `retrieveUserQuotaSummary` 仅返回 `Claude and GPT models`（`3p-weekly` / `3p-5h`），未返回 `google` 池；补测 `fetchAvailableModels` 后发现 `MODEL_PROVIDER_GOOGLE` 实时余额（如 `0.9013366`），遂改为双接口并行合并及读取 `agy-hud` 缓存中的 `raw.data` 模型窗口。
2. **参照 `agy-powertools` 对齐**：
   - 阅读本机 `~/.gemini/config/plugins/agy-powertools/` 下的 `lib/quota.mjs`、`lib/pricing.mjs`、`lib/account-helpers.mjs`、`lib/usage-sync.mjs` 与 `docs/SYNC_AGENT.md`，将官方价表、被动零风控采集策略、7 天/5 小时周期裁剪与 `device-*.json` 快照导入能力合入 `agy-fairpool`。
3. **独立红队审计与修复**：
   - 通过独立 `pi + magpie/codex/gpt-6.2-astra:high` 只读审查全仓 9 个核心文件及测试，输出 18 条问题（4 个 P0、11 个 P1、3 个 P2）。
   - 修复全部 P0（#1–#4）及高危 P1/P2（#5–#7、#9、#10、#12–#17），并将对应攻击 PoC（子目录中插、改配置、无关暂存文件、单票/双票低值投毒、陌生 ID 扩充名册、2 人组虚报 3.5x 反咬、他人离线窗口排除校准、非回环 CSRF 拦截、未来缓存时间拦截、无时区时间戳拦截）全部写成回归测试。
4. **实际验证命令与结果**：
   - 单元测试与回归测试：`node --test tests/*.test.mjs` → 退出码 `0`，`tests 13, pass 13, fail 0`。
   - 3 人含造假模拟演示：`node ./bin/agy-fairpool.mjs demo` → 退出码 `0`，输出 `Given Pool Drop: 30.58%`，`Conservation: PASS | Members 24.78% + Unattributed 5.80% = 30.58%`，精准触发 `UNATTRIBUTED_DROP`（离线 `charlie`）与 `UNDERREPORT_SUSPECT`（`charlie cal=4x`）。
   - 本机真实环境只读干跑：`node ./bin/agy-fairpool.mjs collect --member localtest --dry-run --since 2026-12-05T07:00:00Z` → 退出码 `0`，扫出 4 个会话文件共 84 条脱敏事件（无正文/路径/原始 UUID），成功读出 `claude:fiveHour (0.986302)`、`claude:weekly (0.993151)`、`google:fiveHour (0.882427)` 三个实时桶（期间肉眼观测到 `google:fiveHour` 由 `0.903915` 降至 `0.882427`）。
5. **明确未验证边界**：
   - 尚未在真实远端 GitHub 私有仓库实测分支保护、`CODEOWNERS` 强制审批与 GitHub Pages 部署可见性。
   - 尚未在真实多人 Google One 家庭组双账号环境下实测多方同时观测到的 `remainingFraction` 同步延迟。
   - 未实测浏览器端交互渲染与本地 `serve` 页面的跨浏览器兼容性；尚余 CI 迟到倒填时间戳拦截、日志等长轮换检测（#18）及全时段回归求解留待后续逻辑定型后迭代。

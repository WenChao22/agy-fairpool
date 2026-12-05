# AGY FairPool

开源、零中心服务器、严格守恒的 **Google One / Gemini One 家庭组 Antigravity 共享额度对账工具**（额度监控与价表计权机制参照开源项目 `agy-powertools` 对齐设计）。

不监控任何成员的电脑，不收集任何聊天内容/代码/Token；用 **Google 共享池真实降幅（给定硬总量）+ 多方见证 + Git 防篡改追加账本 + 数学守恒对账** 保证拼车公平。

## 与 `agy-powertools` 对齐的核心可信设计

- **被动零风控配额读取（对齐 `agy-powertools` #231）**：按 `本地 language_server 被动缓存` → `agy-powertools/accounts.json` → `agy-hud 缓存` → `云端 PA 接口` 顺序读取，后台绝不发 `forceRefresh: true`，零额外风控风险。
- **官方 API 价表计权 + 未收录模型兜底（对齐 `pricing.mjs` / #182）**：并发窗口拆分与校准采用 Google AI Studio / Cloud Model Garden 官方单价（`input : cache : output = 1 : 0.05 : 5`，含 Gemini 4 Neon/Hydrogen/Argon/Carbon、Claude Opus/Sonnet 5.5 与 Orchestrator 归一化），新模型永不漏计。
- **7 天 / 5 小时周期边界裁剪 + 防反弹单调检查点（对齐 `quota.mjs` #253 / #276）**：自动过滤过期/未启动窗口并避免 `remainingFraction` 抖动反弹导致重复计费。
- **兼容 `agy-powertools` 多设备快照格式**：内置 `importPowertoolsDeviceSnapshot`，可直接接入 `agy-powertools-usage-sync` v1 的 `device-*.json`。

## 为什么可信（双向信任）

1. **零外部依赖、全开源可审计**：纯 Node.js >= 20 原生模块，无 `node_modules` 黑箱；每条上报记录都经过 [src/schema.mjs](src/schema.mjs) 严格白名单校验，**绝不读取或上传 Prompt、回复正文、思维链、文件路径或 OAuth Token**。
2. **给定总量严格守恒**：总消耗以 Google 官方接口返回的共享池 `remainingFraction` 降幅（精度 `0.01%`）为唯一硬基准，任意周期满足整数级恒等式：
   ```text
   Σ 成员归属消耗 + 未认领黑洞消耗 === Google 给定总消耗
   ```
3. **多方见证总池**：每位成员都可以上报同一共享池余额快照，防止单方（包括车主）篡改总池数据。
4. **三大防作弊检测**：
   - **抓关脚本 / 换设备偷跑**：池子掉了但窗口无人上报 → 记入「未认领黑洞」并标注当时心跳离线成员，**绝不平摊给无辜车友**。
   - **抓改脚本少报数字**：用单人活跃窗口的 `实掉配额 / 上报加权 Token` 做校准；诚实成员系数 ≈ `1.0x`，谁少报 3/4，系数会飙到 `~4.0x` 自动标红。
   - **抓篡改历史 / 越权修改**：私有 GitHub 仓库中每人只写自己目录（`members/<id>/` 与 `witnesses/<id>/`），零合并冲突；`verify --base HEAD~1` 拒绝任何删改历史行或跨目录修改。
5. **人人可本地一键复算**：`reconcile` 是纯确定性函数，任何成员 `git pull` 后在本地运行一条命令即可 100% 复现看板上的每一个数字。

## 30 秒本地演示（含造假拦截效果）

```bash
# 1. 生成 3 人模拟账本（含单人、并发、断联偷跑黑洞、改代码少报 75%）
npm run demo

# 2. 启动静态审计看板预览
npm run serve
# 浏览器打开 http://127.0.0.1:8765
```

## 拼车真实接入步骤

### 1. 车主初始化私有账本仓库（一次性）

```bash
git clone <你的私有账本仓库> my-family-ledger
node ./bin/agy-fairpool.mjs init --ledger ./my-family-ledger/ledger --group "我的家庭组" --members alice,bob,charlie
# 提交 config.json 并邀请成员加入该私有仓库
```

### 2. 每位成员定时采集并同步（同时兼容 AGY CLI 与 Antigravity IDE）

```bash
# 先干跑一次确认采集数据完全脱敏（不写入、不推送）
node ./bin/agy-fairpool.mjs collect --member alice --dry-run

# 正式后台常驻：每 3 分钟增量采集一次并无冲突同步到私有 Git 仓库
node ./bin/agy-fairpool.mjs watch --ledger ./my-family-ledger/ledger --member alice --interval 180 --sync
```

> 首次加入车队时可加 `--since 2026-12-05T00:00:00Z`，避免把入车前的历史对话扫进账本。

### 3. 本地复算或 GitHub Pages 自动发布看板

- 本地复算：`node ./bin/agy-fairpool.mjs reconcile --ledger ./my-family-ledger/ledger`
- 自动看板：把 [.github/workflows/reconcile.yml](.github/workflows/reconcile.yml) 放入私有仓库并在 Settings → Pages 启用 GitHub Actions 部署。

## 运行测试

```bash
npm test
```

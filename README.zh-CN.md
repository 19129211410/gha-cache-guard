[English](./README.md) | 简体中文

# gha-cache-guard

**在 GitHub Actions 10 GB 缓存触发 LRU 频繁驱逐、拖慢 CI 之前及时发现并止损。**

`gha-cache-guard` 是一个零依赖的 Node.js（ESM）CLI 工具与 Composite GitHub Action，用于审计仓库的 GitHub Actions 缓存占用、定位 Key 爆炸问题、识别从未复用的僵尸缓存、评估 LRU 驱逐风险，并在硬保护默认/受保护分支（`refs/heads/main`、`refs/heads/master` 及自定义模式）的前提下安全清理过期 PR 与分支缓存。

## 为什么需要它？

GitHub Actions 默认为每个仓库提供 10 GB 缓存配额（`github/roadmap#1029`）。一旦并发 PR 构建把总用量推过 10 GB，GitHub 后台的 LRU 清理器就会开始驱逐旧条目——如果某个 PR 的缓存 Key 写法有问题（不断产生一次性缓存），就很容易把 `main` 分支的热依赖缓存挤掉，导致整条 CI 流水线反复冷启动。

`gha-cache-guard` 可以把清晰的分析结果直接输出到 `$GITHUB_STEP_SUMMARY` 或本地终端：

- **配额占用与 LRU 风险评级**：按配额使用率划分为 `LOW`（<50%）、`MEDIUM`（50–74.9%）、`HIGH`（75–89.9%）、`CRITICAL`（>=90%）。
- **Key 爆炸诊断**：自动将 8 位及以上十六进制哈希、UUID、run/attempt 编号和 ISO 日期归并成 `<hash>`、`<uuid>`、`<run>`、`<date>` 前缀桶，一眼看出哪类 Key 在失控增长。
- **僵尸缓存（Zombie Cache）检测**：标记满足 `created_at === last_accessed_at` 且存活时长 `>= 24h`（可配置）的条目——即写入后再也没被命中过的缓存。
- **受保护分支安全清理**：默认严格采用 **dry-run（只分析不删除）**。即使显式传入 `--prune`，受保护引用（`refs/heads/main`、`refs/heads/master` 及 `--protect-refs` 通配规则）在生成清理计划与执行删除两阶段都会被硬拦截，**绝不会被删除**。
- **零运行时依赖**：纯 Node.js >=20 ESM 实现，直接使用原生 `fetch` 和 `node:test`。

## 10 行定时巡检 GitHub Action

将以下 workflow 保存到 `.github/workflows/cache-guard.yml`，即可每天在 Actions Job Summary 中生成一份只读审计报告（默认 dry-run）：

```yaml
name: Cache Guard
on:
  schedule:
    - cron: '0 6 * * *'
  workflow_dispatch:
permissions:
  actions: read # 仅当开启 prune: 'true' 时改为 actions: write
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: 19129211410/gha-cache-guard@v0.1.0
        with:
          fail-over-pct: '90'
```

如果需要安全清理非受保护 PR/分支上的僵尸缓存（同时完整保留 `refs/heads/main`、`refs/heads/master` 和 `refs/heads/release/*`）：

```yaml
permissions:
  actions: write
jobs:
  prune:
    runs-on: ubuntu-latest
    steps:
      - uses: 19129211410/gha-cache-guard@v0.1.0
        with:
          protect-refs: 'refs/heads/main,refs/heads/master,refs/heads/release/*'
          prune: 'true'
          max-delete: '25'
```

### Action 输出（Outputs）

| 输出名称 | 说明 |
| --- | --- |
| `usage-bytes` | 当前活跃缓存总字节数 |
| `quota-pct` | 缓存配额使用率百分比 |
| `risk-level` | LRU 驱逐风险级别（`LOW`、`MEDIUM`、`HIGH` 或 `CRITICAL`） |
| `zombie-count` | 检测到的僵尸缓存总数 |
| `reclaimable-bytes` | 非受保护僵尸缓存中可安全回收的字节数 |
| `pruned-count` | 实际删除的缓存条数（dry-run 模式下为 `0`） |

## CLI 用法

### 线上仓库审计（默认 Dry-Run）

```bash
export GITHUB_TOKEN="ghp_..."
npx gha-cache-guard --repo owner/repo
```

也可以直接用 Node.js 运行（无需安装任何依赖）：

```bash
node ./bin/gha-cache-guard.mjs --repo owner/repo --format text
```

### 基于导出的 JSON Fixture 离线审计

```bash
node ./bin/gha-cache-guard.mjs \
  --fixture ./tests/fixtures/sample-caches.json \
  --format text
```

输出适用于 GitHub Step Summary 的 Markdown 报告或机器可读的 JSON：

```bash
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format markdown
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format json
```

### Dry-Run 与显式真实清理

清理操作**默认始终为 dry-run**，除非明确指定 `--prune`：

```bash
# 1. 先预览清理候选列表（安全、只读）
node ./bin/gha-cache-guard.mjs --repo owner/repo --prune-dry-run --protect-refs refs/heads/main,refs/heads/release/*

# 2. 仅永久删除非受保护的僵尸缓存（需要具备 actions:write 权限的 token）
node ./bin/gha-cache-guard.mjs --repo owner/repo --prune --max-delete 20 --protect-refs refs/heads/main,refs/heads/release/*
```

### CLI 参数说明

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--repo <owner/repo>` | `$GITHUB_REPOSITORY` | 目标仓库 |
| `--fixture <file.json>` | — | 使用导出的 JSON 缓存快照执行离线审计 |
| `--token <token>` | `$GITHUB_TOKEN` | GitHub API Bearer token（回退读取 `$GH_TOKEN`） |
| `--api-base-url <url>` | `https://api.github.com` | GitHub REST API 基础地址（支持 GHES） |
| `--quota-gb <N>` | `10` | 仓库缓存配额上限，单位 GB（按 1024 进制 GiB 计算） |
| `--zombie-hours <N>` | `24` | 判定从未复用缓存为僵尸缓存的最短存活小时数 |
| `--protect-refs <csv>` | `refs/heads/main,refs/heads/master` | 逗号分隔的受保护引用或通配符，绝不参与清理 |
| `--prune-dry-run` | `true` | 仅规划可清理项，不发送任何 `DELETE` 请求 |
| `--prune` | `false` | 显式启用真实删除，仅删除符合条件的非受保护僵尸缓存 |
| `--max-delete <N>` | 不限制 | 单次运行最多选中/删除的僵尸缓存数量上限 |
| `--fail-over-pct <N>` | 关闭 | 配额使用率超过 `N%` 时以退出码 `2` 结束 |
| `--format <fmt>` | `text` | 输出格式：`text`、`json` 或 `markdown` |
| `--step-summary` | `false` | 将 Markdown 报告追加写入 `$GITHUB_STEP_SUMMARY` |
| `--github-output` | `false` | 将 Action 输出写入 `$GITHUB_OUTPUT` |
| `--now <iso-date>` | 当前时间 | 覆盖当前时间戳，便于可复现的离线审计 |
| `-h, --help` | — | 显示帮助信息 |
| `-v, --version` | — | 显示版本号（`0.1.0`） |

### 退出码

- `0`：审计完成且未超过设定阈值。
- `1`：参数错误、缺少凭证或 fixture、GitHub API 请求失败，或删除过程中出现失败。
- `2`：缓存配额使用率超过 `--fail-over-pct` 阈值。

## ESM 编程接口

```js
import {
  createGitHubApiClient,
  analyzeCaches,
  planPrune,
  executePrune,
  formatMarkdownReport,
} from 'gha-cache-guard';

const client = createGitHubApiClient({
  repo: '19129211410/my-repo',
  token: process.env.GITHUB_TOKEN,
});

const [usage, { actions_caches: caches }] = await Promise.all([
  client.getCacheUsage(),
  client.listCaches(),
]);

const analysis = analyzeCaches({ caches, usage, quotaGb: 10, zombieHours: 24 });
const plan = planPrune(analysis, { protectRefs: ['refs/heads/main', 'refs/heads/release/*'] });
const result = await executePrune(plan, client, { dryRun: true });

console.log(formatMarkdownReport(analysis, plan, result));
```

TypeScript 类型声明随包提供，见 [`types/index.d.ts`](./types/index.d.ts)。

## 开发与测试

需要 Node.js >= 20（无需安装任何依赖）：

```bash
node --test
```

## 安全与隐私

- Token 仅通过 `Authorization: Bearer` 请求头发送到 `--api-base-url`，不会打印到 stdout、stderr 或任何报告中。
- 只读审计仅需 `actions: read` 权限；真实清理（`--prune`）必须显式开启，且需要 `actions: write` 权限。
- 受保护引用会在 `planPrune()` 中过滤，并在 `executePrune()` 内执行二次深度防御校验，拒绝删除任何受保护分支缓存。
- 漏洞上报流程请参见 [SECURITY.md](./SECURITY.md)。

## 开源协议

[MIT](./LICENSE)

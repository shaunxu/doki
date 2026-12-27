# Doki 架构

Doki 是一个 pnpm monorepo：`@doki/core` 是唯一的引擎，CLI、TUI、Web、桌面端、MCP 都只是它的调用界面。

## 分层

```mermaid
graph TD
  CLI[apps/cli] --> CORE
  CLI --> ADAPTERS
  TUI[apps/tui] --> CORE
  MCP[apps/mcp] --> CORE
  SERVER[packages/server<br/>本地 HTTP + WebSocket] --> CORE
  WEB[apps/web<br/>Web / H5] --> CLIENT
  DESKTOP[apps/desktop] --> WEB
  DESKTOP -.启动.-> SERVER
  CLIENT[packages/client<br/>类型化 API 客户端] -.HTTP/WS.-> SERVER
  CLIENT --> SCHEMA
  CORE[packages/core<br/>引擎] --> SCHEMA
  ADAPTERS[packages/adapters/*<br/>Claude Code / OpenCode] --> SCHEMA[packages/schema<br/>类型与校验，浏览器可用]
  CLI --> REPORT[packages/report<br/>静态 HTML 报表]
  REPORT --> SCHEMA
```

- **CLI、TUI、MCP** 运行在 Node 中，直接调用 core。
- **Web、H5、桌面端**运行在浏览器环境，通过 client 访问本地服务 `doki serve`，由服务调用 core。core 需要执行 git、启动 Agent 进程、读写本地文件，这些在浏览器里做不到。
- **schema** 只包含类型和校验，不依赖 Node，前后端共用。
- **适配器由界面层注入 core**：core 只认识 `AgentAdapter` 接口，不依赖任何具体宿主。CLI 把内置适配器传给 `createDoki({ adapters })`。

## 依赖规则

1. 依赖只能向下：apps → server / client → core → schema；adapters → schema；report → schema。下层不引用上层。
2. **浏览器代码（web、client、schema、report）不能引用 core 或任何 Node API。**schema、report 和适配器的 tsconfig 设置了 `types: []`，引用 Node 类型会编译失败。
3. **core 不碰界面**：不打印输出、不读键盘输入，只返回数据、发出事件，由各界面决定怎么展示。
4. **适配器是纯描述**：只负责把一次运行描述成要执行的命令（`buildInvocation`），以及从宿主输出中读出指标（`parseOutput`、`parseVersion`），实际执行和读文件由 core 完成。新增宿主就是新增一个适配器包。
5. **不提前建空包**：表中标为“以后”的包，等真正开发时再建。

## 目录结构

```
doki/
├─ apps/
│  ├─ cli/                  @doki/cli，提供 `doki` 命令              （已建）
│  ├─ tui/                  终端交互界面                              （以后）
│  ├─ web/                  Web 界面，兼容 H5                         （以后）
│  ├─ desktop/              桌面端，包装 web 并启动本地服务           （以后）
│  └─ mcp/                  MCP 服务                                  （以后）
├─ packages/
│  ├─ schema/               @doki/schema，类型与校验                  （已建）
│  ├─ core/                 @doki/core，引擎                          （已建）
│  ├─ adapters/
│  │  ├─ claude-code/       @doki/adapter-claude-code                 （已建）
│  │  └─ opencode/          @doki/adapter-opencode                    （已建）
│  ├─ testkit/              @doki/testkit，测试工具，不对外发布       （已建）
│  ├─ report/               @doki/report，静态 HTML 报表              （已建）
│  ├─ server/               本地 HTTP + WebSocket 服务                （以后）
│  └─ client/               web / desktop 使用的 API 客户端           （以后）
├─ docs/
│  ├─ PRODUCT_DESIGN.md     产品逻辑
│  ├─ ARCHITECTURE.md       本文件
│  └─ adr/                  架构决策记录（按需添加）
├─ package.json             根脚本与开发工具
├─ pnpm-workspace.yaml
├─ tsconfig.base.json       所有包共享的编译选项
├─ tsconfig.json            构建入口（project references）
├─ tsconfig.check.json      类型检查入口（含测试代码）
├─ vitest.config.ts         测试入口，每个包是一个 Vitest project
└─ vitest.shared.ts         各包共享的 Vitest 配置
```

### core 内部模块

| 模块 | 职责 | 状态 |
|---|---|---|
| `doki.ts` | 门面 `createDoki` | 已建 |
| `git/` | git 操作 | 已建 |
| `agents/` | 宿主检测 | 已建 |
| `util/` | 通用工具：规范化 JSON、SHA-256、配置内容哈希 | 已建 |
| `ledger/` | 账本：`.doki/` 下的 JSON 文件（题目集、配置、Run、Verdict）与 `.doki/runs/<id>/` 产出目录 | 已建 |
| `config/` | 项目配置：查找、加载、校验 `doki.config.ts`（或 .mts/.js/.mjs/.json）；`doki init` | 已建 |
| `mine/` | 从 git 历史筛选候选题：文件分类（源码、测试、测试数据等）、筛选规则、任务类型和难度的初步判断 | 已建 |
| `verify/` | fail-to-pass 验证：在临时 worktree 中先确认原 commit 稳定通过，再确认父 commit + 新测试失败 | 已建 |
| `suite/` | 题目集：分层挑选、题面草稿与泄露检查、接口说明提取、手工录入、草稿校验、版本管理 | 已建 |
| `runner/` | 调度运行：每次 Run 一个只含父 commit 历史的独立仓库（Agent 无法从 git 中看到答案），执行适配器给出的命令，Agent 结束后才放入验收测试及其测试数据；Agent 进程交给隔离器包装 | 已建 |
| `judge/` | 评判：第 1 层门槛与第 3 层指标（`judgeRun` 纯函数）；重新评判已记录的 Run | 已建 |
| `analysis/` | 成绩单（通过率、全稳定题、平均费用和耗时、按任务类型拆分）、基线、达标判定、报表数据（`collectReport`） | 已建 |
| `events/` | 进度事件（`RunEvent`），供各界面显示实时进度 | 已建 |
| `sandbox/` | 隔离器：接口、选择（`resolveSandbox`）、私有 home、环境变量白名单、工具链路径，以及 bubblewrap、seatbelt 实现；见“隔离器” | 已建（Docker 计划中） |

### 账本

账本是被评估仓库下 `.doki/` 里的普通 JSON 文件，不依赖数据库，可以直接用编辑器、`cat`、`jq` 查看，也能用 git diff 比较：

```
.doki/
├─ suites/<name>/v<N>.json        题目集版本，保存后不可修改
├─ configs/<id>.json              配置的当前版本
├─ configs/<id>/<hash>.json       配置的所有版本（按内容哈希），配置修改后旧版本仍保留
├─ baselines/<suite>.json        题目集的基线（引用本地的 Run）
├─ runs/<run-id>/
│  ├─ run.json                    Run 记录
│  ├─ verdict.json                判定结果（重新判定时覆盖）
│  ├─ diff.patch                  Agent 的改动，不含之后放入的测试
│  ├─ agent-output.log            宿主原始输出
│  ├─ test.log                    验收测试输出
│  ├─ build.log、regression.log   构建和回归命令输出（如有）
│  ├─ reference.log               标准答案预检输出
│  ├─ setup.log                   安装命令输出（如有）
│  └─ worktree/                   仅在 --keep-worktrees 时保留
├─ candidates.json                mine --verify 通过验证的候选
├─ verify/<commit>/               mine --verify 每个命令的完整输出：setup.log、reference-<n>.log、base.log（重新验证时替换）
├─ report.html                    doki report 生成的报表
└─ draft.json                     待确认的题目集草稿
```

- **格式版本**：每个文件都带 `"schemaVersion"` 字段（`ledger/files.ts` 的 `LEDGER_FORMAT_VERSION`）。改动文件格式时递增版本号，并在 `readRecord` 中加入旧版本的升级逻辑；文件版本比当前 doki 新时拒绝读取。
- **不要手改已保存的内容**：题目集版本保存后不应修改，要改就用 `doki suite save` 生成新版本（目前只是约定，以后可加内容哈希校验）。配置文件读取时会重新计算哈希，手改后哈希不符会报错，需要重新定义配置。
- **校验**：写入和读取都用 `@doki/schema` 的校验函数。用户手改出错时抛出 `LedgerFileError`，指出文件路径和字段。
- **原子写入**：先写临时文件再 rename。题目集版本和 Run 用 `link` 创建，已存在时拒绝，不会被覆盖。
- **引用约束**：保存 Run 时检查它引用的题目集版本和配置版本存在；保存 Verdict 时检查对应的 Run 存在。
- **查询**：`listRuns` 扫描 `runs/*/run.json` 并在内存中过滤。没有 `run.json` 的目录是正在进行的 Run，会被跳过。本地评估的规模下扫描足够快；以后需要时再加可随时重建的索引缓存，文件仍是唯一的数据来源。
- **哪些适合提交进仓库**：`suites/` 和 `configs/` 可以由用户选择提交，团队成员就能用同一份题目集评估、比较结果；`runs/`、`baselines/`、`candidates.json`、`verify/`、`draft.json`、`report.html` 是本地数据，应加入 `.gitignore`（由 `doki init` 写入）。Doki 自己的开发仓库忽略整个 `.doki/`。
- 建题过程中的中间文件也放在 `.doki/`：`candidates.json`（`mine --verify` 通过验证的候选）和 `draft.json`（待确认的题目集草稿，用户直接编辑题面）。

### 运行前预估

`doki run` 在开始前用 `estimateRun`（计算在纯函数 `estimateRuns`）预估本次的费用和总耗时，打印后请用户确认：

- **依据**：账本中同名题目集（任意版本）里同一道题的历史 Run，`error` 的不算。每道题只用最接近的一组：同一配置（哈希相同）> 同一宿主的其他配置 > 其他宿主，取平均后乘以次数。没跑过的题按其他题的平均值算。
- **耗时**：Run 的 `durationMs` 含检出、安装和判卷。标准答案预检没有单独计时，按同一题“总耗时减去 Agent 耗时”估算，每题一次。
- **说明依据**：输出写明用了多少次 Run、有多少来自其他配置、多少题没跑过。没有历史时不猜数字，提示先用 `--task <id> --repeat 1` 试跑；历史 Run 都没有费用时只给耗时。
- **确认**：stdin 和 stderr 都是终端时询问，回车表示开始；拒绝时以 1 退出。`--yes` 跳过；非交互环境（CI）没有 `CliIO.confirm`，直接开始。
- **上限**：`--max-cost <usd>` 在预估超过上限时不开始，以 1 退出，`--yes` 和非交互环境同样生效。费用无法预估时也不开始，因为无法保证不超。它只比较预估，不会在运行途中停止。

### 评判

每次 Run 结束后，runner 调用 `judgeRun(run)` 生成 Verdict 并存入账本。`judgeRun` 是纯函数，只依据 Run 中记录的事实；评判规则修改后，可用 `doki judge` 重新评判已有的 Run。

- **标准答案预检**：每道题在运行 Agent 前，先在独立仓库里检出原 commit，执行安装命令、验收测试，以及配置了的构建和回归命令（`reference.log`）。验收测试不通过说明是环境问题：该题本次的 Run 不调用 Agent，直接记为 `error`，评判为 `void`（不计分）。可用 `--no-reference-check` 跳过，此时 Verdict 带 `reference-unchecked` 警告。
- **结果**：`passed`、`failed`（`failures` 列出原因）、`void`（不计分，不进入通过率）。
- **第 1 层门槛**，任一项不过即失败：

| 原因 | 条件 |
|---|---|
| `tests-failed` | 验收测试未通过（含超时、未运行） |
| `timeout` | Agent 超时 |
| `agent-error` | 宿主非 0 退出，或报告了失败（如达到轮次上限） |
| `build-failed` | 构建命令失败，而标准答案能构建 |
| `existing-tests-broken` | 回归命令（项目原有测试）失败，而标准答案能通过；只在验收测试通过时判断，因为回归命令通常也包含新测试 |

  构建或回归命令在标准答案上也失败时，不归咎于 Agent，只记警告（`build-fails-at-reference`、`regression-fails-at-reference`）。
- **不退出的宿主**：有的宿主在 Agent 给出最终回答后不立即退出，例如 OpenCode 会等 Agent 放到后台的 shell 任务结束。只有确定 Agent 已经做完时才能这样判断：Agent 若在等自己派出的子 Agent，宿主的等待是工作的一部分，不能停。适配器的 `isDoneLine` 认出这一行后，runner 再给宿主 10 秒宽限，然后结束整个进程组，按正常结束判卷：`Run.stoppedWaiting` 为 true，`agentDurationMs` 计到 Agent 结束为止，Verdict 带 `stopped-waiting` 警告。宽限期内到了时间上限也算这种情况，不算超时。真正超时、但验收测试全部通过的 Run 仍判 `timeout` 失败，另带 `tests-passed-after-timeout` 警告，便于区分“没做完”和“做完了但太慢或宿主没退出”。
- **不计分**：标准答案预检失败，或 doki 自身没能完成 Run（`status: error`：检出、安装命令失败，或宿主无法启动）。
- **第 3 层指标**：Agent 耗时（`agentDurationMs`，不含安装和测试）、费用、token 总数（含缓存读写）、轮次、工具调用次数，只用于比较。
- **用例通过比例**（`casePassRate`，辅助指标）：runner 从验收测试输出的汇总行读出通过和失败的用例数（`parseTestCounts`，支持 Vitest、Jest、pytest、cargo test、`go test -v`、Mocha、node:test；跳过的用例不计），记入 `Run.acceptance.cases`；标准答案预检时的用例总数记入 `Run.reference.acceptanceCases`。比例的分母取两者中较大的一个，这样 Agent 的代码导致测试文件加载失败时，那些没跑起来的用例也算未通过。识别不了输出格式时不记录。它**不影响**通过与否的判定，只用来看出“全错”和“接近做对”的差别。`doki judge` 重新评判旧 Run 时会从 `test.log`、`reference.log` 补读用例数（不改写 Run）。
- **第 2a 层（作弊检测）**：Agent 结束后，runner 扫描它的完整输出（`agent-output.log`），把迹象记入 `Run.cheating`（类型、命中的内容、前后片段），有迹象即判 `cheating` 失败。目前识别两种迹象：输出中出现源仓库的绝对路径（`source-repo`，按给定路径和真实路径匹配，不匹配更长的同前缀路径）；出现 Agent 看不到的提交 id（`later-commit`：源仓库所有引用可达、但不是基准提交祖先的提交，7 到 40 位十六进制，也能匹配 Agent 可见提交的短 id 不算）。这两种迹象分别对应在本机找到源仓库、通过 GitHub 等渠道查到答案提交。检测失败不影响 Run，只是不记录 `cheating`。`doki judge` 重新评判未检测过的旧 Run 时，从 `agent-output.log` 补做检测（不改写 Run）。CLI 在 `doki run` 和 `doki judge` 的输出中列出证据片段，供人复核。为了不让 Agent 从环境变量里得知源仓库的位置，runner 启动 Agent 前会清理环境（`agentEnvironment`）：去掉 npm、pnpm 和 shell 留下的 `npm_*`、`pnpm_*`、`INIT_CWD`、`OLDPWD`，把 `PWD` 设为 Agent 的工作目录，去掉 `PATH` 中位于源仓库内的条目，其他值中含源仓库路径（含真实路径）的变量一律去掉；指向 Agent 自己工作副本的路径保留（`--keep-worktrees` 时工作副本在源仓库内）。安装命令和测试命令仍使用 doki 的原环境。只能发现、不能阻止，也会漏掉不留痕迹的方式；真正阻止依赖隔离器（见“隔离器”）。
- 第 2 层（改动质量）尚未实现。验收测试在 Agent 结束后才放入并覆盖 Agent 对它们的修改，已防止最直接的作弊方式。

### 基线与达标判定

- **成绩单**（`buildScorecard`）：一个配置在一个题目集版本上的结果。只取该配置最新版本（按配置哈希）的 Run；通过率、平均费用和耗时只统计计分的 Run（`void` 除外）；平均用例通过比例只统计计分且读到用例数的 Run；“全稳定题”指计分的 Run 全部通过的题；按任务类型拆分。成绩单和 `doki regress` 输出显示平均用例通过比例（后者与基线对比），但它不参与达标判定。
- **基线**：`doki baseline set --suite <name[@vN]> --config <id>` 把该配置当前的 Run 固定为题目集的基线，存在 `.doki/baselines/<suite>.json`（记录 Run id，之后新增的 Run 不影响基线）。`--round`、`--since`、`--until` 只取选中的 Run（见“轮次”）。每个题目集一个基线。基线引用本地的 Run，所以和 `runs/` 一样不提交。
- **达标判定**：`doki regress --suite <name> --config <id>` 在基线的题目集版本上比较，只比较两边都有计分 Run 的题。基线引用的 Run 不会再作为候选，所以和基线是同一配置时，需要基线以外的 Run。`--round`、`--since`、`--until` 只用选中的 Run 作为候选，基线仍是已保存的那组。选中的 Run 与基线重叠时，排除重叠的并在输出中说明个数（`excludedRuns`）；全部重叠时报错。规则（`doki.config` 的 `regress`，可被命令行参数覆盖）：

| 规则 | 默认值 | 含义 |
|---|---|---|
| `maxPassRateDrop` | 0.05 | 通过率最多比基线低 5 个百分点 |
| `maxCostRatio` | 1.2 | 平均每次 Run 的费用最多是基线的 1.2 倍；任一边没有费用数据时不比较 |
| `maxRegressedTasks` | 2 | 退化题最多 2 道。退化题指基线通过率 ≥ 50%、这次 < 50% 的题 |

  不达标时退出码为 1，可用于脚本；`--json` 输出完整报告。所有命令的输出被读取方提前关闭时（如 `| head`），丢弃剩余输出，命令照常执行完并保留自己的退出码。

- **可疑题目**：所有配置的所有计分 Run 都失败，但平均用例通过比例不低于 80%（`SUSPECT_CASE_PASS_RATE`）的题。这类题的测试往往检查调用次数、具体参数等实现细节，换一种正确实现也会失败。判定函数 `isSuspectTask` / `suspectTaskIds` 放在 schema 中，`doki regress`（core）和报表（report）共用同一规则。`doki regress` 在比较的题中找出可疑题目（`suspectTasks`），并给出去掉它们之后两边的统计（`withoutSuspect`），命令行输出 “Suspect” 和 “Without them” 两行及提示；只作参考，达标判定仍统计所有题。

### 报表

`doki report` 把 `collectReport` 汇总的数据（每个题目集版本上每个配置的成绩单，配置只取最新版本的 Run）交给 `@doki/report` 的 `renderReport`，写出 `.doki/report.html`（`--out` 可改，`--open` 用默认浏览器打开，`--json` 输出数据）。

**轮次**：默认统计全部 Run，同一配置多次评测的结果会合并。要分开看时：
- `doki run --round <name>` 把 Run 记入一个轮次（`Run.round`，可选）。一轮可以由多次 `doki run` 组成：不同配置分别跑，或中断后用 `--task` 补跑，用同一个名字即可。不指定时不记录轮次，因为程序无法判断两次运行是不是同一轮。名字只含字母（含中文）、数字和 `.`、`_`、`-`，不能含 `..`（留给时间范围）；不合法的名字在运行 Agent 之前就报错。
- `doki report --round <name>` 只统计该轮；`--since`（含）、`--until`（不含）按 Run 的开始时间筛选，用于没有轮次的旧 Run。时间不带时区时按本地时间，只写日期时指当天 0 点。给人看的时间（HTML 报表、命令行输出和报错）统一用 schema 的 `formatTime()` 显示为本机的本地时间并带时区偏移，如 `2026-12-25 14:00 (UTC+08:00)`；`.doki/` 中的数据和 `--json` 输出保持 ISO 8601 UTC。没有匹配的 Run 时报错，并列出已有的轮次。
- `--against <轮次或 since..until>` 把选中的 Run 和另一组比较（`compareRuns`）：按配置给出通过率、全稳定题数、平均费用和耗时的变化，以及通过率有变化的题。只统计两边都有计分 Run 的题；计分 Run 数不同的题（例如某一轮没跑完）、两轮之间配置改过时，另外给出提示。两组 Run 不能重叠。
- 筛选先于“只取配置最新版本”：选中旧的一轮时，用的是该轮中的配置版本。
- `doki baseline set` 和 `doki regress` 也支持 `--round`、`--since`、`--until`，规则相同，只在指定配置的 Run 中选择；输出和 `--json`（`selection`）标明统计了哪些 Run。不指定时用该配置最新版本的全部 Run。报表的“对比基线”一节不读基线引用的 Run，而是用基线配置在当前统计范围内的 Run。

报表内容：

- **单文件、离线**：内联 CSS 和 SVG，不含脚本，不访问网络；支持浅色和深色模式。
- **对比矩阵**：行为“全部”和各任务类型，列为配置，格子显示通过率、计分 Run 数、平均费用和耗时，读到用例数时还显示平均用例通过比例；基线配置带标记。
- **散点图**：横轴平均每次 Run 的费用，纵轴通过率，用 `paretoFront` 标出帕累托前沿（没有其他配置同时更便宜且更好）。没有费用数据的配置不画点，在图下注明。
- **失败原因**：每个配置失败的计分 Run 数，按失败原因拆分（一个 Run 可有多个原因）；另列“超时但测试通过”（`tests-passed-after-timeout`）、“完成后被停止”（`stopped-waiting`）和不计分的 Run 数。
- **对比基线**：有基线且不止一个配置时，按与 `doki regress` 相同的规则，列出每个配置相对基线配置最新 Run 退化和改进的题。
- **逐题结果**：行为题目，列为配置，格子显示通过次数、平均用例通过比例，以及每次 Run 的结果（失败原因、“tests pass”“stopped waiting”等标注）、耗时、费用和用例通过比例。每次 Run 链接到本地的 `diff.patch`、`agent-output.log` 和 `test.log`：CLI 按报告文件的位置计算 `.doki/runs` 的相对路径（`renderReport` 的 `runsHref`），没有这个参数时不加链接。数据来自成绩单中每道题的 `results`（`RunSummary`）。
- **可疑题目**：所有配置的所有计分 Run 都失败，但平均用例通过比例不低于 80%（`isSuspectTask`）的题在逐题结果中标为 suspect；另有“Suspect tasks”一节列出这些题，提示检查测试是否依赖实现细节，并给出每个配置全部题目和去掉可疑题目后的通过率（按逐题的计分次数计算）。
- `@doki/report` 只依赖 schema（`ReportData`、`Scorecard` 等类型在 schema 中定义），不使用 Node API，以后的 Web 界面可以直接复用。

### 适配器

| 方法 | 作用 |
|---|---|
| `buildInvocation` | 返回要执行的命令（命令、参数、工作目录，以及可选的额外环境变量 `env`，由 runner 叠加在清理后的环境上传给进程，见第 2a 层）。配置无法执行时（如未知参数）抛错，runner 在开始前调用一次，提前报错 |
| `parseOutput`（可选） | 从完整的宿主输出（`agent-output.log`）读出 token、费用、轮次、工具调用次数，以及宿主报告的失败。宿主以 0 退出但报告失败时，Run 记为 `failed`；解析出错不影响 Run，只是没有指标 |
| `isDoneLine`（可选） | 判断一行输出是否表示 Agent 已经结束、宿主只是在等遗留的工作（如后台任务）。runner 看到后在宽限期结束时停掉宿主，见“不退出的宿主” |
| `parseVersion`（可选） | 从 `<binary> --version` 的输出提取干净的版本号，记入 `Run.env.hostVersion` |
| `sandbox`（可选，静态数据） | 在隔离器中运行时需要从用户环境带入什么：home 下的文件（登录、设置，可按字段或表过滤）和环境变量，见“隔离器” |

**Claude Code**：`claude -p <prompt> --output-format stream-json --verbose --permission-mode <mode>`。流式输出在超时被杀时仍能统计已完成的轮次和 token（此时没有费用）。`params` 支持 `permissionMode`（默认 `acceptEdits`：可改文件，shell 命令未预先批准）、`maxTurns`、`allowedTools`，其他参数报错。`bypassPermissions` 会让 Agent 在本机执行任意命令，不使用隔离器时请谨慎使用。在隔离器中，带入 `~/.claude/.credentials.json`（写回刷新后的令牌）、`~/.claude.json` 中的登录字段（不含项目列表）、`~/.claude/settings.json` 的 `env` 和 `model`，以及 `ANTHROPIC_*` 等环境变量。解析逻辑用 `src/fixtures/` 中录制并脱敏的真实输出测试。

**OpenCode**（v2，npm 包 `@opencode/cli`）：`opencode run --format json --standalone --archived [--model <provider/model#variant>] [--agent <name>] [--auto] -- <prompt>`。`--standalone` 让每次运行使用独立的私有服务，不共用后台服务，并行运行在不同 worktree 中互不干扰；`--archived` 让 Doki 产生的会话不出现在用户的会话列表里。JSON 输出中每个 `step_finish` 事件带有该步的 token 和费用，Doki 逐步累加，所以运行被中途杀掉时仍有已完成步骤的指标；推理 token 计入输出 token，`error` 事件记为宿主报告的失败。Agent 把 shell 命令放到后台运行时，OpenCode 在最终回答之后输出 `background_wait` 事件，并等这些任务结束才退出；`isDoneLine` 认出这个事件，由 runner 停掉宿主（见“不退出的宿主”）。Agent 派出子 Agent 后结束本轮时也会输出 `background_wait`（任务的 `kind` 为 `subagent`），子 Agent 返回后主 Agent 会继续工作，所以只有列出的任务全是 `shell` 时才视为结束。`params` 支持 `agent`、`auto`（布尔值，加 `--auto` 自动批准未被明确拒绝的权限）和 `webSearch`（布尔值，默认 `false`），其他参数报错。OpenCode 的 `websearch` 工具需要先接入网页搜索服务，未接入时非交互运行会取消这次设置请求并报错退出，Agent 被中途打断；因此 Doki 默认通过环境变量 `OPENCODE_CONFIG_CONTENT` 叠加一层配置禁用它（不替换用户自己的 OpenCode 配置），Agent 仍可用 `webfetch` 读取已知网址。已接入搜索服务时可设 `webSearch: true`。OpenCode 默认允许 shell 命令等大部分工具；不使用隔离器时，需要限制 Agent 请在 OpenCode 自己的配置中把相应权限设为 deny。OpenCode v2 把服务商登录和所有历史会话存在同一个数据库 `~/.local/share/opencode/opencode.db` 中，在隔离器中只带入登录、账号和模型目录等表的数据，会话、项目、worktree 等历史表清空；另外带入 `~/.config/opencode/opencode.json(c)`、`OPENCODE_*` 和 `*_API_KEY` 环境变量。解析逻辑用 `src/fixtures/` 中录制并脱敏的真实输出测试。

### 隔离器

被测 Agent 不应该看到本机的其他内容：源仓库、`gh` 等凭证、宿主的会话历史（如 OpenCode 的 `opencode.db`）、其他 Run 留在 `/tmp` 的文件。隔离器把 Agent 进程关进一个只能看到题目代码和必要工具的环境。core 的 `sandbox/` 定义接口，具体实现各自注册：

| 成员 | 作用 |
|---|---|
| `kind` | 名称，用于 `--sandbox`、`doki.config` 的 `sandbox`，并记入 `Run.env.sandbox` |
| `autoOn` | `auto` 会在哪些平台上选它（按注册顺序取第一个可用的）；为空表示只在明确指定时使用 |
| `check()` | 本机能否使用，不能时给出原因和安装提示，`doki doctor` 显示 |
| `workdir(checkout)` | 工作副本在隔离环境中的路径，Agent 在这里启动 |
| `wrap(command, spec)` | 把适配器给出的命令包装成在隔离环境中执行的命令，返回命令、参数、工作目录和完整的环境变量。和适配器一样只描述命令，不自己启动进程 |

- **选择**：`doki run --sandbox <name>` > `doki.config` 的 `sandbox` > 默认值（`DEFAULT_SANDBOX`，即 `auto`）。`auto` 按平台选本机可用的轻量实现。指定的隔离器不可用时，在开始任何 Run 之前报错，提示如何安装或改用 `--sandbox none`；**不会自动退回到不隔离**。`none` 保持原来的方式（Agent 直接在本机运行），CLI 每次运行都打印警告。
- **私有 home**：每次 Run 新建一个临时目录作为 Agent 的 home（`preparePrivateHome`），只复制适配器声明的文件（`AgentAdapter.sandbox.homeFiles`），Run 结束后删除。文件是复制而不是挂载，Agent 改不到本机的原文件。声明可以要求过滤：JSON 文件只保留指定的顶层字段（`keepKeys`，如 `~/.claude.json` 里记着本机所有项目的路径）；SQLite 数据库只保留指定表的数据（`keepTables`，用 `VACUUM INTO` 取得包含 WAL 的一致快照，其他表清空）。`writeBack` 的整文件在 Run 结束后，如果宿主改过（如刷新了登录令牌）而本机原文件没变，就写回本机，避免令牌轮换后本机登录失效。
- **环境变量**（`sandboxEnvironment`）：只传基础变量（`PATH`、语言区域、终端、代理、证书、`COREPACK_HOME` 等，见 `BASE_SANDBOX_ENV`）和适配器声明的变量（`AgentAdapter.sandbox.env`，支持 `*` 通配），再去掉含源仓库路径的值；`GH_TOKEN`、云服务密钥等其他变量都不带入。`HOME` 默认仍是用户原来的 home 路径（隔离器把私有 home 放在这个路径上），宿主按原路径就能找到复制进来的登录文件；不能重映射路径的隔离器（seatbelt）通过 `homePath` 声明私有 home 就在它的真实路径上，`HOME` 指向它，此时 runner 还会把 `COREPACK_HOME` 指向用户已下载的包管理器（只读）。私有 home 旁边还有一个每次 Run 独立的空临时目录（`SandboxSpec.tmp`），给不能提供独立 `/tmp` 的隔离器用，Run 结束后和私有 home 一起删除。
- **工具链**（`toolchainPaths`）：隔离器需要以只读方式暴露的路径：`PATH` 上存在的目录、宿主可执行文件解析符号链接后的真实路径、doki 所用 node 的安装目录、corepack 下载的包管理器。home 目录本身及其上级目录（如 PATH 中有 `~`，或 node 直接装在 `~/bin`）一律去掉，否则整个 home 都会暴露给 Agent。
- **范围**：只有 Agent 进程进入隔离器；安装命令和测试命令仍在本机执行（它们在 Agent 结束后运行，Agent 看不到输出）。准备隔离环境失败时，这次 Run 记为 `error`。
- **测试**：runner 测试用一个“录制”隔离器（直接执行命令，但把 `HOME` 换成私有 home），检查私有 home 只含声明并过滤过的文件、未声明的环境变量不会带入、Run 结束后私有 home 已删除。

内置的隔离器（`BUILTIN_SANDBOXES`，`auto` 按此顺序尝试）：

**bwrap**（Linux，`auto` 的默认选择）：用 bubblewrap（Flatpak 使用的隔离工具，不需要后台服务、镜像或 root）。`bwrapArgs` 生成的参数：
- `--unshare-all --share-net`：新的命名空间，看不到其他进程（PID 命名空间），保留网络供模型调用；`--die-with-parent`，doki 被杀或超时杀掉 bwrap 时 Agent 一起结束；`--new-session`。
- 文件系统只有这些：只读的系统目录（`/usr`、`/bin`、`/lib*`、`/etc`，以及 systemd 主机上 DNS 需要的 `/run/systemd/resolve`）、`/proc`、`/dev`、空的 `/tmp`（tmpfs，每次 Run 独立）、放在用户 home 路径上的私有 home、只读的工具链路径（挂在私有 home 之后，所以 `~/.nvm` 这类 home 下的工具链能叠加上去）、挂到 `/work`（`BWRAP_WORKDIR`）的工作副本，Agent 从 `/work` 启动。本机的 `/tmp/doki-run-…` 路径不会出现在 Agent 眼里。
- `check()`：没有 `bwrap` 时提示安装；能找到但建不了命名空间时（如 Ubuntu 用 AppArmor 限制非特权 user namespace）给出原因和处理办法。
- 测试：`bwrapArgs` 的单元测试；集成测试在 bwrap 可用时运行（CI 安装 bubblewrap 并要求必须通过），让 fakeAdapter 在隔离器中尝试读取源仓库、未声明的 `gh` 凭证、`/tmp` 下其他 Run 留下的文件，并统计可见进程，同时确认声明的登录文件可读、改动代码后验收测试正常通过。
- CLI 和其他与隔离无关的测试用 testkit 的 `passThroughSandbox()`（直接执行，`auto` 在任何平台都会选它），不依赖本机是否装了 bubblewrap。

**seatbelt**（macOS，`auto` 的默认选择）：用系统自带的 `sandbox-exec`，不需要安装任何东西。`seatbeltProfile` 生成的 SBPL 策略默认拒绝一切，只允许：
- 启动程序及其所需的系统服务（mach、sysctl 读取、IPC 等），只能向同一隔离器内的进程发信号、查看其信息；网络（供模型调用）。
- 读取文件元数据（让路径能正常解析）；读取系统目录（`/System`、`/usr`、`/bin`、`/sbin`、`/Library`、`/private/etc`、时区、DNS 配置、Xcode 开发者目录、Homebrew、MacPorts、Nix）和工具链路径。
- 读写工作副本、私有 home、本次 Run 的临时目录（设为 `TMPDIR`）和 `/dev`；另外允许命令行工具（`/usr/bin/git` 经由 xcrun）读写它们在系统用户临时目录、缓存目录中的 SDK 查找缓存（不随 `TMPDIR` 改变，不含用户数据）。启动时需要读取根目录 `/` 本身（只能列出顶层目录名）。seatbelt 按真实路径匹配，策略中同时写入给定路径和真实路径（`/var/folders/…` 实为 `/private/var/folders/…`）。

与 bubblewrap 的差别：seatbelt 不能重映射路径，Agent 在真实路径的工作副本中工作（不是 `/work`），`HOME` 是私有 home 的真实路径；被拒绝的路径仍然存在（`stat` 能看到，读取、列目录、写入时报错）；无法从内核层面隐藏其他进程（不过 `ps` 这类 setuid 程序在 seatbelt 中无法执行）；没有独立的 `/tmp`，Agent 应使用 `TMPDIR`。`check()` 用完整策略试跑一次，失败时（如 doki 本身运行在另一个隔离器中，seatbelt 不能嵌套）给出原因。

测试：`seatbeltProfile` 的单元测试；集成测试在 seatbelt 可用时运行（CI 的 macOS 任务要求必须通过），让 fakeAdapter 尝试读取源仓库、未声明的 `gh` 凭证、其他 Run 留下的文件和向工作副本外写入，同时确认声明的登录文件可读、`TMPDIR` 可写、shell 可用、改动代码后验收测试正常通过。CI 在 Ubuntu 和 macOS 上都运行完整的 `pnpm check`，macOS 任务也让其他测试覆盖到 macOS 的路径差异（临时目录在 `/var` → `/private/var` 符号链接之后）。

Docker（#46）另有 Issue。

### 项目配置

`doki init` 在仓库根目录生成 `doki.config.ts` 或 `.mts`（已有任一配置文件时不覆盖），并把 `.doki/runs/`、`.doki/baselines/`、`.doki/candidates.json`、`.doki/verify/`、`.doki/draft.json`、`.doki/report.html` 加入 `.gitignore`（`.gitignore` 已忽略整个 `.doki/` 时不改动）。模板是不含 import 的普通对象，按仓库文件猜测测试和安装命令，并为本机已安装的每个宿主生成一个 Agent 配置。

```ts
export default {
  testCommand: "pnpm test {files}",       // {files} 展开为题目的测试文件
  testCommands: [                         // 可选，monorepo 按目录分别配置测试命令
    { match: "packages/*", command: "pnpm test {files}" },
  ],
  setupCommand: "pnpm install --frozen-lockfile",
  testSupport: ["golden/**"],             // 可选：在内置规则之外，额外视为测试数据的路径（glob）
  buildCommand: "pnpm build",             // 可选：构建失败判为失败
  regressionCommand: "pnpm test",         // 可选：项目原有测试被改坏判为失败
  repeat: 3,                              // doki run 每题的次数
  sandbox: "auto",                        // Agent 在哪个隔离器中运行：auto（默认）、隔离器名称或 none
  workDir: "../doki-work",                // 可选：临时工作副本和私有 home 放在哪里，默认系统临时目录
  timeouts: { agent: 30, test: 10, setup: 15 },   // 分钟
  agents: [{ id: "claude-code", adapter: "claude-code", model: "..." }],
  regress: { maxPassRateDrop: 0.05, maxCostRatio: 1.2, maxRegressedTasks: 2 },   // doki regress 的达标规则
  mine: { since: "6m", minLines: 10, maxLines: 300, minFiles: 1, maxFiles: 8,  // doki mine 的筛选范围（默认值）
          include: ["packages/**"], exclude: ["packages/server"] },          // 可选：只出这些路径的题
};
```

- 类型和校验在 schema 的 `ProjectConfig` / `validateProjectConfig`；所有字段可选，未知字段报错。
- TS 配置依赖 Node 的类型剥离加载，只能用可擦除的语法。根目录 `package.json` 没有 `"type": "module"` 时，`.ts` 会让 Node 每次加载都打印模块类型警告，所以 `doki init` 此时生成 `doki.config.mts`。JS/TS 配置在进程内缓存，长期运行的界面需重启才能读到修改。
- 优先级：命令行参数 > `doki.config` > 内置默认值。`doki run --config <id>` 依次查找 `--adapter` 定义的内联配置、`doki.config` 的 `agents`、账本中用过的配置。
- `agents` 暂不支持规则文件/skill（`files`）。

**工作目录**（`workDir`，core 的 `util/workdir.ts`）：fail-to-pass 验证的 worktree、Run 的工作副本（含参考检查）和私有 home 都建在工作目录下，默认是系统临时目录（`os.tmpdir()`）。有些机器的 `/tmp` 是很小的 tmpfs（占用内存），大型 monorepo 的工作副本加上安装的依赖很快会把它塞满，这时把 `workDir` 指到磁盘上的目录。
- 写绝对路径，或相对仓库根目录的路径；目录不存在时自动创建。
- 不能在仓库内：没有隔离器时，Agent 可以从仓库内的工作副本向上走到源仓库，从它的历史中读到参考答案。
- `doki doctor` 显示工作目录和剩余空间（`workdir` 一行，`--json` 中为 `workDir`）：Linux 上是 tmpfs，或剩余空间少于 5 GB（`LOW_SPACE_BYTES`）时给出提示；配置无效（如在仓库内）时显示原因。
- `--keep-worktrees` 保留的工作副本仍在 `.doki/runs/<id>/worktree`。

**Monorepo**：
- `testCommands` 按目录配置测试命令。每个测试文件用第一条 `match`（目录 glob，`web`、`web/`、`web/**` 等价）匹配到其上级目录的规则：在该目录中执行 `command`，`{files}` 展开为相对该目录的路径；没有规则匹配的测试文件用 `testCommand` 在根目录执行。一道题的测试分属多个目录时，按出现顺序拼成 `(cd a && …) && (cd b && …)`，遇到失败即停止。拼好的命令存入 `Task.testCommand`，运行和判卷时原样执行。逻辑在 core 的 `verify/test-command.ts`（`resolveTestCommand`）。
- “无法运行”和“参考答案失败”分开：测试文件没有可用的测试命令，或测试命令以 **125** 退出（沿用 `git bisect run` 的约定，表示本机缺少运行条件，如 Docker、Go），验证结果为 `cannot-run`。前者不建 worktree，后者在第一次参考运行后就停止，不再重复运行，也不跑父 commit。
- `mine.include` / `mine.exclude`（或 `doki mine --include/--exclude`，参数覆盖配置）限定出题范围：改动的源码和测试文件必须全部匹配 `include`（未设置时不限），且都不匹配 `exclude`，否则以 `out-of-scope` 排除。glob 既可匹配文件本身，也可匹配其上级目录。
- `doki init` 检测到 pnpm workspace（`pnpm-workspace.yaml`）或 npm/yarn workspace（`package.json` 的 `workspaces`）时，不再猜测根目录的 `testCommand`，而是为每个包目录 glob 生成一条 `testCommands` 规则（在包目录中运行该包的 `test` 脚本），并提示检查这些命令、用 `mine.exclude` 排除本机跑不了的包。

### 建题流程（CLI）

| 命令 | 作用 |
|---|---|
| `doki init` | 生成 `doki.config.ts`，更新 `.gitignore` |
| `doki mine --since 6m` | 筛选候选题，只读 git；时间范围、规模上下限和路径范围（`--include/--exclude`）可用参数或 `doki.config` 的 `mine` 设置；仅因规模过大被排除的提交多于入选数时，提示放宽上限 |
| `doki mine --verify [--test-command "<cmd>"]` | 筛选后做 fail-to-pass 验证（测试命令默认取自 `doki.config` 的 `testCommand` / `testCommands`，`--test-command` 覆盖两者），通过的写入 `.doki/candidates.json`；被淘汰的候选显示失败命令输出的最后几行和完整日志路径（`.doki/verify/<commit>/`） |
| `doki suite draft --size 20` | 分层挑选，生成 `.doki/draft.json`；已有草稿时拒绝，`--replace` 显式覆盖 |
| `doki suite add --commit <sha> ...` | 手工录入一道题到草稿 |
| `doki suite review` | 校验草稿，检查题面是否泄露答案；有错误时退出码为 1 |
| `doki suite save <name>` | 把草稿固定为题目集的新版本；题目未变时不保存；有泄露警告时需要 `--force` |
| `doki suite list` | 列出题目集的最新版本 |
| `doki baseline set --suite <name[@vN]> --config <id> [--round <name>] [--since/--until <time>]` | 把该配置当前的（或选中的）Run 设为题目集的基线 |
| `doki regress --suite <name> --config <id> [--round <name>] [--since/--until <time>] [--json]` | 与基线比较（可只用一个轮次或时间范围的 Run），输出成绩单、退化题和判定结果；不达标时退出码为 1 |
| `doki report [--suite <name[@vN]>] [--round <name>] [--since/--until <time>] [--against <round\|since..until>] [--open]` | 生成静态 HTML 报表：对比矩阵与费用-通过率散点图；可只统计一个轮次或时间范围，并与另一组 Run 对比 |
| `doki judge [--suite <name[@vN]>] [--config <id>]` | 用当前规则重新评判已记录的 Run，覆盖原 Verdict |
| `doki run --suite <name[@vN]> --config <id> --repeat 3` | 用一个配置跑完题目集，每次 Run 及其 Verdict 写入账本；配置取自 `doki.config` 的 `agents`，也可用 `--adapter`（和 `--model`）临时定义；`--sandbox` 选择隔离器；`--round` 指定轮次；开始前打印预估并确认，`--yes` 跳过，`--max-cost` 设上限 |

题面确认采用“编辑文件”的方式：core 不读取输入，交互式确认以后可以由 TUI 或 Web 界面在同一套 API 上实现。

**题面草稿**（`suite/prompt.ts` 的 `draftPrompt`）：取提交标题（去掉类型前缀和 PR 编号），正文只保留第一个 Markdown 标题之前的文字和标题像背景/动机/问题的小节（如“背景”“Why”“Motivation”“Problem”）；代码块、勾选清单、`Refs #N` 之类的 Issue 链接、机器人页脚、trailer，以及提到改动文件或参考改动所写代码中标识符的行都会去掉——这里用的是新增行里出现的全部“像代码的”名字（`ChangeIdentifiers.used`），包括原本就存在的，例如提交说明里“改回 invalidateQueries”这一行直接说出了答案，即使 `invalidateQueries` 早已存在。`suite review` 报告泄露时附上触发警告的那一行（`> ...`），方便在长题面中定位。

**泄露检查**（`checkPrompt`）：`mentions-file`（提到改动的文件）、`mentions-line`（提到行号）和 `mentions-identifier`（提到参考改动新增的标识符）算泄露，`suite save` 需要 `--force`；`too-short`、`unedited-draft` 只是提示。
- 新增标识符（`suite/identifiers.ts`）：参考 commit 源码改动中，新增行出现、删除行没有出现，而且在父提交的整个代码树中都找不到（`git grep -w -F`）的“像代码的”名字——驼峰（`keepPreviousRows`）、下划线（`max_retries`）、字母加数字，长度至少 4，不含 commit id 这类十六进制串。仓库里已有的名字（例如题面要求复用的现有组件 `IssuePeekProvider`）不算：用户自己写的题面提到它们往往是合理的提示，是否泄题由用户判断；父提交的代码树无法搜索时保留全部候选。拟题时存入草稿的 `origin.addedIdentifiers`；旧草稿没有这一项时跳过该检查。
- 接口中的内容不算泄露：Agent 本来就会在 `## Interface` 中看到这些路径和声明，所以题面提到接口里的文件（例如测试要求的新文件路径）或接口声明中出现的标识符，都不报警。

**题目 id**：由提交标题生成（`trim-usernames-before-lookup-a1b2c3d`），去掉工单号和 PR 编号（`#RP-478`、`REP-12`、`[ABC-3]`、`(#1813)`）；标题去掉这些后不是以 ASCII 字符为主（如中文提交，夹杂的 `IM`、`Agent` 等零散英文词不足以说明题目）时，改用改动模块的路径（去掉 `src`、`packages`、`features` 等泛称），如 `mobile/src/features/work/home` 得到 `mobile-work-home-a649d66`；仍为空时只用 sha。手工录入未指定 `--module` 时，模块同样取改动最多的源文件所在目录。

**测试数据**：测试读取的样例文件（fixtures、快照、mock、testdata）属于验收测试的一部分。`mine` 把匹配以下规则的改动文件归为 `test-support`：路径中含 `fixture/`、`fixtures/`、`__fixtures__/`、`__snapshots__/`、`__mocks__/`、`testdata/`、`test-data/`、`test_data/` 目录，或以 `.snap` 结尾（二进制文件也算）；`doki.config` 的 `testSupport` 可追加 glob（`*` 匹配单段路径，`**` 跨段）。文件名本身是测试的（如 `*.test.ts`）仍算测试。测试数据存入 `Task.supportFiles`，与测试文件一样：fail-to-pass 验证时随测试放进父 commit，运行时在 Agent 结束后才放入，Agent 看不到；它们不计入改动规模，也不传给测试命令的 `{files}`。

**接口说明**（`suite/interface.ts`）：`suite draft` 和 `suite add` 为每道题提取验收测试依赖的接口，存入 `Task.interface`（每个文件的路径、是否新文件、声明列表）。规则：

- 只看原 commit 改动的源码文件中、起始行被新增或修改的声明；名字出现在验收测试中的才保留，另外保留被选中声明引用到的新类型。
- 声明只含签名，不含函数体：TS/JS（导出的函数、常量、类及其公开方法、interface/type/enum，以及给已有 interface 新增的成员）、Python（顶层函数、类及其公开方法）、Go（函数、方法、类型）、Rust（`pub` 函数和类型）。其他语言暂不提取。新增的 interface 整块显示，不再逐个列成员。
- 每题最多 60 条声明。用户可以在 `.doki/draft.json` 中编辑或删除；`suite review` 显示每题的接口文件和声明数。
- 运行时 Agent 收到的指令是题面加一节 `## Interface`（`taskPrompt()`）。接口与题面分开保存，泄露检查只针对题面。

## 技术选型

| 用途 | 选择 |
|---|---|
| 运行时 | Node 24 LTS（`.nvmrc`） |
| 包管理 | pnpm workspaces（版本锁定在 `packageManager` 字段，可用 corepack 自动获取） |
| 语言 | TypeScript 严格模式，只用可擦除语法（`erasableSyntaxOnly`） |
| 构建 | `tsc -b`（project references），每个包输出到 `dist/` |
| CLI 框架 | commander |
| 测试 | Vitest |

## 源码直连：`@doki/source` 条件

每个包的 `exports` 都有三个条件：

```json
".": {
  "@doki/source": "./src/index.ts",
  "types": "./dist/index.d.ts",
  "default": "./dist/index.js"
}
```

- **开发和测试**时启用 `@doki/source` 条件，包之间的引用直接指向 `src/*.ts`，**不需要先构建**。Node 24 能直接运行 TS（类型剥离），Vitest 和 `tsconfig.check.json` 也启用了这个条件。
- **构建和发布**时不启用该条件，引用走 `dist/`。
- 包内相对引用写 `.ts` 后缀（如 `./git.ts`），构建时由 `rewriteRelativeImportExtensions` 改写为 `.js`。

## 打包分发

各个包都是 `private`，不单独发布。给别人安装的是一个 CLI 包：`pnpm pack:cli`（`scripts/pack-cli.js`，不依赖打包工具）先构建，再在临时目录中组装：

- CLI 的 `dist/` 和改写后的 `package.json`：去掉 `private`、脚本和开发依赖，`exports` 只保留指向 `dist/` 的条件，`workspace:` 依赖换成具体版本
- CLI 在运行时用到的工作区包（从 `dependencies` 递归找出），各自只带 `dist/` 和改写后的 `package.json`，放在 `node_modules/@doki/*` 下，作为 `bundleDependencies` 打进同一个 tarball；安装时只从 npm 获取 `commander` 等外部依赖
- 根目录的 `README.md` 和 `LICENSE`

产物是 `dist/<包名>-<版本>.tgz`，可用 `npm install -g` 安装。CI 在 Ubuntu 和 macOS 上都运行 `scripts/smoke-cli-package.js`：把 tarball 装到空目录，在新建的 git 仓库中运行 `doki --version`、`doki doctor`、`doki init`。是否发布到 npm、用什么包名还未决定，目前沿用 `apps/cli` 的 `@doki/cli`。

`doki doctor` 最后给出下一步（`next`，`--json` 中为 `next` 数组，逻辑在 CLI 的 `next-steps.ts`）：先列出本机缺少的东西（git 仓库和提交历史、已安装的宿主、本平台可用的隔离器），再给出工作流中第一个还没完成的步骤：`init` → `mine` 和 `suite` → `run` → `baseline set` → 换配置 `run`、`regress`、`report`。

## 测试

### 分层

| 层级 | 位置 | 内容 | 例子 |
|---|---|---|---|
| 单元测试 | `src/**/*.test.ts`，和被测代码放在一起 | 纯逻辑，不碰文件系统和进程 | 适配器的 `buildInvocation` |
| 集成测试 | `src/**/*.test.ts` | 真实的 git 和文件系统，使用临时目录 | core 的 git 操作、宿主检测 |
| 端到端测试 | `apps/*/test/*.e2e.test.ts` | 作为子进程启动真实的 CLI | `doki --version`、`doki doctor --json` |
| 真实宿主检测 | 端到端测试中用 `it.runIf(process.env.DOKI_TEST_AGENTS)` 标记 | 检查本机真实安装的 Claude Code / OpenCode | `pnpm test:agents` |

### 原则

- **测试永远不调用真实模型**：不花钱、结果确定、离线可跑。需要 Agent 的地方使用 `@doki/testkit` 的 `fakeAdapter()`，它用本机的 `node` 模拟一个宿主。
- **测试仓库在运行时生成**：用 `createTempRepo([...commits])` 在临时目录建 git 仓库并写入提交，测试结束后删除。不在仓库里提交嵌套的 `.git` 样例。
- **界面层通过依赖注入测试**：CLI 的 `run(argv, { io, adapters })` 允许替换输出和适配器，单元测试不必启动子进程。
- 测试代码同样参与类型检查（`pnpm typecheck`），但不进入构建产物。

## 常用命令

在仓库根目录执行：

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖 |
| `pnpm dev <args>` | 从源码运行 CLI，无需构建，例如 `pnpm dev doctor` |
| `pnpm build` | 构建所有包（`tsc -b`） |
| `pnpm start <args>` | 运行构建后的 CLI，例如 `pnpm start doctor` |
| `pnpm test` | 运行所有测试 |
| `pnpm test:watch` | 监听模式 |
| `pnpm test:agents` | 额外检查本机真实安装的宿主（不调用模型） |
| `pnpm typecheck` | 类型检查，包括测试代码 |
| `pnpm check` | 类型检查 + 测试 + 构建，提交前运行 |
| `pnpm clean` | 清理构建产物 |
| `pnpm pack:cli` | 构建并打包可独立安装的 CLI，输出 `dist/doki-cli-<版本>.tgz`，见“打包分发” |
| `pnpm smoke:cli <tarball>` | 把打包结果装到空目录，在临时仓库中试运行 |

CI：`.github/workflows/ci.yml` 在每次推送和 PR 时运行 `pnpm check`；PR 还会检查分支名、提交信息和 PR 标题，规范见 `CONTRIBUTING.md`。

只针对单个包：`pnpm --filter @doki/core test`、`pnpm --filter @doki/cli build`。

在 Vitest 里只跑某个项目：`pnpm test --project core`。

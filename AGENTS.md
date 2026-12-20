# AGENTS.md

本文件是给 AI 编码助手（Claude Code、OpenCode、Cursor 等）的项目说明。`CLAUDE.md` 是指向本文件的软链接，只需维护这一份。

## 项目是什么

Doki 是一个本地运行的编码 Agent 评估工具：从用户仓库的历史 commit 出题，让不同的 Agent 配置（宿主 × 模型 × 参数）来做，用该 commit 自带的测试判卷，再按通过率、成本、速度和基线对比。

动手前先读：
- 产品逻辑：`docs/PRODUCT_DESIGN.md`
- 架构、依赖规则、测试策略：`docs/ARCHITECTURE.md`

## 产品硬性约束

- **Doki 自身从不调用模型**。所有模型调用都由用户本机的宿主（`claude`、`opencode` 等）用用户自己的凭证发起。不要添加任何直连模型 API 的代码。
- **不做团队协作功能**：共享看板、多人权限、任务分发都不在范围内。团队需求只通过导出报告、只读分享满足。
- 判卷标准是“验收测试是否通过”，不是“代码和原 commit 是否一致”。

## 仓库结构

pnpm monorepo，Node 24，TypeScript，ESM。

- `packages/schema`：共享类型和校验。**禁止使用 Node API**（tsconfig 设了 `types: []`），浏览器端也会用。
- `packages/core`：唯一的引擎，入口是 `createDoki()`。所有界面都调用它。
- `packages/adapters/*`：每个宿主一个适配器，只依赖 schema。
- `packages/report`：静态 HTML 报表，只依赖 schema，不使用 Node API。
- `packages/testkit`：测试工具，不对外发布。
- `apps/cli`：`doki` 命令。

## 架构规则（必须遵守）

1. 依赖只能向下：apps → core → schema；adapters → schema。下层不能引用上层。
2. **core 不依赖任何具体适配器**，由界面层通过 `createDoki({ adapters })` 注入。
3. **core 不碰界面**：不用 `console`、不读输入、不调用 `process.exit`，只返回数据或发出事件。
4. **适配器和隔离器只描述命令**：适配器用 `buildInvocation` 描述要执行的命令，隔离器（core 的 `sandbox/`）用 `wrap` 把它包装成在隔离环境中执行的命令，都不自己启动进程。
5. 不提前创建空包，需要时再建；新增包时同步更新根 `tsconfig.json` 的 references 和 `docs/ARCHITECTURE.md`。

## 代码约定

- 包内相对引用写 `.ts` 后缀：`import { git } from './git/git.ts'`。
- 只用可擦除的 TS 语法（`erasableSyntaxOnly`）：不用 `enum`、`namespace`、构造函数参数属性。用 `as const` 数组加联合类型代替 enum。
- 类型导入用 `import type`（启用了 `verbatimModuleSyntax`）。
- 执行外部命令用 `execFile` 加参数数组，不拼接 shell 字符串。唯一的例外是用户配置的测试命令和安装命令，它们本身就是 shell 命令，统一通过 core 的 `runShell()` 执行（独立进程组，超时会杀掉整组进程）；插入其中的路径用 `shellQuote()` 转义。
- 跨包引用走包名（`@doki/core`），不用相对路径跨越包边界。
- 代码、注释、CLI 输出用英文；`docs/` 下的文档用中文。

## 测试约定

- **测试永远不调用真实模型。**需要 Agent 时用 `@doki/testkit` 的 `fakeAdapter()`。
- 需要 git 仓库时用 `createTempRepo([...commits])` 现场生成，测试结束后清理。不提交嵌套的 `.git` 样例。
- 单元测试和集成测试放在 `src/**/*.test.ts`，与被测代码相邻；端到端测试放在 `apps/*/test/*.e2e.test.ts`。
- 依赖本机真实宿主的测试用 `it.runIf(process.env.DOKI_TEST_AGENTS)` 标记，默认跳过。
- 隔离器的集成测试在本机能用该隔离器时运行（CI 中必须运行）；其他需要跑 Agent 的测试注入 `@doki/testkit` 的 `passThroughSandbox()`，不依赖本机装了哪个隔离器。
- 界面层通过依赖注入测试，例如 CLI 的 `run(argv, { io, adapters })`。
- 新功能和修复都要带测试。

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖 |
| `pnpm dev <args>` | 从源码运行 CLI，无需构建 |
| `pnpm test` | 运行全部测试 |
| `pnpm test --project core` | 只跑某个包的测试 |
| `pnpm typecheck` | 类型检查（含测试代码） |
| `pnpm build` | 构建 |
| `pnpm check` | 类型检查 + 测试 + 构建 |
| `pnpm pack:cli` | 打包可独立安装的 CLI（`dist/doki-cli-<版本>.tgz`） |

## 工作流程

需要 `gh` 已安装并登录（`gh auth status`）。

### 原则

- **只做用户要求的 Issue**，不主动挑选任务。
- 用户一次给出多个 Issue 时，逐个完成，每个都走完下面的全流程再开始下一个。如果某个 Issue 的“依赖”一节里有未关闭的 Issue，先完成依赖的那个（同样走全流程）。
- 一个 Issue 对应一个分支、一个 PR。
- **默认自主推进，不逐步请示。**只在两种情况下停下来问用户：需求不明确（Issue 范围模糊、与文档冲突、验收标准无法判断），或需要技术决策（多种方案各有明显取舍、要引入新依赖、要改动架构规则或公共接口）。

### 一个 Issue 的完整流程

1. **找到 Issue**：用 `gh issue view <编号>` 读范围和验收标准。用户的需求还没有对应的 Issue 时，按下文规范新建一个。
2. **开分支**：`git checkout main && git pull --ff-only`，再 `git checkout -b <type>/<kebab-case-描述>`。
3. **读上下文**：`docs/` 中的相关章节、要改动的包的现有代码和测试。
4. **实现并写测试**：按 Issue 的范围逐项实现，每项都带测试（见“测试约定”）。改动架构、命令或约定时，在同一个 PR 里更新 `docs/ARCHITECTURE.md` 和本文件。不自行扩大范围，发现范围外的问题就另建 Issue。
5. **本地检查**：`pnpm check` 必须全部通过。失败就修复，不跳过、不删除测试、不用 `--no-verify`。
6. **提交并开 PR**：提交、推送分支，按 `.github/pull_request_template.md` 写 PR 描述，用 `Refs #<编号>` 关联 Issue（**不用 `Closes`**，Issue 在第 10 步手动关闭），归入对应的 milestone。
7. **等 CI**：`gh pr checks <分支> --watch`。失败就修复后追加提交再推送（不强推）。
8. **PR Review**：以审查者的视角重新审读整个 diff（`gh pr diff <编号>`），把结果用 `gh pr comment` 写成 PR 评论，格式见下文。
9. **合并**：同时满足以下两点才能合并——CI 全部通过，且**最新一条** Review 评论的结论是“通过”。否则按 Review 中的“必须修改”项修复、追加提交，回到第 7 步，并发布新的 Review 评论。如果 `main` 在此期间有新提交（分支保护要求分支与 `main` 同步），用 `gh pr update-branch <编号>` 把 `main` 合并进来（不 rebase、不强推），同样回到第 7 步。满足后执行 `gh pr merge <编号> --squash --delete-branch`，再切回 `main`，运行 `git pull --ff-only` 和 `git fetch --prune`。
10. **总结并关闭 Issue**：用 `gh issue comment` 写总结（格式见下文），然后 `gh issue close <编号>`。
11. **向用户汇报**：PR 链接、主要改动、Review 中发现并修复的问题；有多个 Issue 时继续下一个，全部完成后统一汇报。

### PR Review 评论格式

```markdown
## Review：通过 ✅（或：需要修改 ❌）

### 检查项
- [x] 满足 Issue 的范围和验收标准
- [x] 遵守架构规则和代码约定
- [x] 测试覆盖新增逻辑和边界情况
- [x] 文档已同步（不涉及时注明）

### 问题
1. **[必须修改]** `path/to/file.ts:42` 问题描述及原因
2. **[建议]** `path/to/file.ts:88` 问题描述（不阻塞合并）
```

有任何“必须修改”项，结论就是“需要修改”。“建议”项不阻塞合并，不在本次修改的，另建 Issue 或在总结中注明。

### Issue 总结格式

```markdown
## 总结

已通过 #<PR 编号> 合并。

### 完成内容
- ...

### 关键决策
- ...（没有可写“无”）

### 后续事项
- ...（遗留问题、新建的 Issue；没有可写“无”）
```

### 规范

- **Issue**：加上 `type:*` 和 `scope:*` 标签，按需加 `priority:*`，归入对应的 milestone（当前是 `v0.2`）。依赖关系写在正文的“依赖”一节。
- **所有改动都走分支 + PR**，不直接推送 `main`，只用 squash 合并。
- **分支名**：`<type>/<kebab-case-描述>`，如 `feat/mine-command`、`fix/verify-timeout`。type 与提交类型相同。
- **提交信息**遵循 Conventional Commits（commitlint 检查）：`<type>(<scope>): <subject>`，英文、小写开头、不加句号，如 `feat(core): add fail-to-pass verification`。
  - type：build、chore、ci、docs、feat、fix、perf、refactor、revert、style、test
  - scope 可省略，可选值见 `commitlint.config.js` 的 `SCOPES`；新增包时同步添加
- **PR 标题**也要符合提交规范（squash 合并时会成为 `main` 上的提交信息）。
- 不发布 npm 包，除非用户要求。
- 面向人类贡献者的详细说明见 `CONTRIBUTING.md`。

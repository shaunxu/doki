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
- `packages/testkit`：测试工具，不对外发布。
- `apps/cli`：`doki` 命令。

## 架构规则（必须遵守）

1. 依赖只能向下：apps → core → schema；adapters → schema。下层不能引用上层。
2. **core 不依赖任何具体适配器**，由界面层通过 `createDoki({ adapters })` 注入。
3. **core 不碰界面**：不用 `console`、不读输入、不调用 `process.exit`，只返回数据或发出事件。
4. **适配器是纯函数**：只描述要执行的命令（`buildInvocation`），不自己启动进程。
5. 不提前创建空包，需要时再建；新增包时同步更新根 `tsconfig.json` 的 references 和 `docs/ARCHITECTURE.md`。

## 代码约定

- 包内相对引用写 `.ts` 后缀：`import { git } from './git/git.ts'`。
- 只用可擦除的 TS 语法（`erasableSyntaxOnly`）：不用 `enum`、`namespace`、构造函数参数属性。用 `as const` 数组加联合类型代替 enum。
- 类型导入用 `import type`（启用了 `verbatimModuleSyntax`）。
- 执行外部命令用 `execFile` 加参数数组，不拼接 shell 字符串。
- 跨包引用走包名（`@doki/core`），不用相对路径跨越包边界。
- 代码、注释、CLI 输出用英文；`docs/` 下的文档用中文。

## 测试约定

- **测试永远不调用真实模型。**需要 Agent 时用 `@doki/testkit` 的 `fakeAdapter()`。
- 需要 git 仓库时用 `createTempRepo([...commits])` 现场生成，测试结束后清理。不提交嵌套的 `.git` 样例。
- 单元测试和集成测试放在 `src/**/*.test.ts`，与被测代码相邻；端到端测试放在 `apps/*/test/*.e2e.test.ts`。
- 依赖本机真实宿主的测试用 `it.runIf(process.env.DOKI_TEST_AGENTS)` 标记，默认跳过。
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

## 工作流程

- **任务用 GitHub Issues 管理。**动手前先找对应的 Issue（`gh issue list`），没有就先建一个：加上 `type:*` 和 `scope:*` 标签，归入对应的 milestone（当前是 `v0.1`）。依赖关系写在 Issue 正文的“依赖”一节。
- PR 描述写 `Closes #<编号>`，合并后 Issue 自动关闭。
- **所有改动都走分支 + PR**，不直接推送 `main`。CI 通过后才能合并。
- **分支名**：`<type>/<kebab-case-描述>`，如 `feat/mine-command`、`fix/verify-timeout`。type 与提交类型相同。
- **提交信息**遵循 Conventional Commits（commitlint 检查）：`<type>(<scope>): <subject>`，英文、小写开头、不加句号，如 `feat(core): add fail-to-pass verification`。
  - type：build、chore、ci、docs、feat、fix、perf、refactor、revert、style、test
  - scope 可省略，可选值见 `commitlint.config.js` 的 `SCOPES`；新增包时同步添加
- PR 标题也要符合提交规范（squash 合并时会成为 main 上的提交信息）。
- **提交前必须运行 `pnpm check` 并全部通过。**
- 详细说明见 `CONTRIBUTING.md`。
- 改动架构、命令或约定时，同步更新 `docs/ARCHITECTURE.md` 和本文件。
- 未经用户要求，不要提交、推送或发布 npm 包。

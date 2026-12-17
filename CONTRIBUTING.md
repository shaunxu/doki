# 贡献指南

## 流程

1. 找到或新建对应的 Issue。
2. 从最新的 `main` 创建分支，分支名符合下面的规范。
3. 提交改动，提交信息符合 Conventional Commits。
4. 本地运行 `pnpm check`（类型检查 + 测试 + 构建）。
5. 推送分支，创建 PR：PR 标题同样符合提交规范，描述中写 `Refs #<编号>`（不用 `Closes`）。
6. 在 PR 中发布 Review 评论（格式见 `AGENTS.md`）。
7. CI 全部通过且最新的 Review 结论为“通过”后，squash 合并到 `main`。
8. 在 Issue 中写总结，然后手动关闭 Issue。

## Issue

任务都记录在 GitHub Issues 中，新建时使用模板（功能需求或缺陷报告）。

| 标签 | 用途 |
|---|---|
| `type:*` | 与提交类型对应：feat、fix、docs、refactor、test、perf、build、ci、chore |
| `scope:*` | 与提交 scope 对应：repo、deps、schema、core、testkit、adapters、cli；`scope:report` 为计划中的报表包预留 |
| `priority:high` / `priority:low` | 优先级，可选 |

版本计划用 milestone 管理，当前是 `v0.1`（MVP）。Issue 之间的依赖写在正文的“依赖”一节。

**不要直接推送 `main`。**

## 分支命名

```
<type>/<kebab-case-描述>
```

例如 `feat/mine-command`、`fix/verify-timeout`、`docs/adr-0001`。只能用小写字母、数字、`-` 和 `.`。

type 与提交类型一致：build、chore、ci、docs、feat、fix、perf、refactor、revert、style、test。

## 提交信息

```
<type>(<scope>): <subject>
```

- 例如 `feat(core): add fail-to-pass verification`、`fix(cli): handle missing repo path`、`docs: update architecture`
- subject 用英文，小写开头，结尾不加句号
- scope 可省略；可选值见 `commitlint.config.js` 中的 `SCOPES`
- 不兼容的改动在 type 后加 `!`，或在正文写 `BREAKING CHANGE:`

## 检查在哪里执行

| 检查 | 本地（git hook，安装依赖时自动启用） | CI（PR） |
|---|---|---|
| 提交信息 | `commit-msg` hook | 检查 PR 内所有提交 |
| 分支名 | `pre-push` hook | 检查 PR 的源分支 |
| 禁止直接推送 main | `pre-push` hook | GitHub 分支保护 |
| PR 标题 | — | 检查 |
| 类型检查、测试、构建 | 手动 `pnpm check` | 每次推送和 PR |

手动检查：`pnpm lint:branch`（当前分支名）、`pnpm lint:commits`（相对 `origin/main` 的提交）。

本地 hook 可以用 `--no-verify` 绕过，但 CI 的检查绕不过去。

## main 分支保护

- 必须通过 PR 合并，且 `check` 和 `conventions` 两项检查通过、分支与 `main` 保持同步
- 只允许 squash 合并，提交标题取自 PR 标题；合并后自动删除源分支
- 禁止强制推送和删除 `main`
- 仓库管理员可以绕过上述规则强制合并，仅用于紧急情况

# 贡献指南

## 流程

1. 从最新的 `main` 创建分支，分支名符合下面的规范。
2. 提交改动，提交信息符合 Conventional Commits。
3. 本地运行 `pnpm check`（类型检查 + 测试 + 构建）。
4. 推送分支，创建 PR，PR 标题同样符合提交规范。
5. CI 全部通过后合并到 `main`。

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
| 禁止直接推送 main | `pre-push` hook | — |
| PR 标题 | — | 检查 |
| 类型检查、测试、构建 | 手动 `pnpm check` | 每次推送和 PR |

手动检查：`pnpm lint:branch`（当前分支名）、`pnpm lint:commits`（相对 `origin/main` 的提交）。

本地 hook 可以用 `--no-verify` 绕过，但 CI 的检查绕不过去。

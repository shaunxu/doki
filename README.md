# doki
Doki — put your coding agent to the test, on your own code.

Doki 用你自己仓库里的历史 commit 出题，让不同的编码 Agent 配置（宿主 × 模型 × 参数）来考试，按通过率、成本、速度对比，判断新配置是否达标。

- 产品逻辑：[docs/PRODUCT_DESIGN.md](docs/PRODUCT_DESIGN.md)
- 架构与开发约定：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 开发

需要 Node 24 和 pnpm（`corepack enable` 会按 `packageManager` 字段自动获取）。

```bash
pnpm install
pnpm dev doctor     # 从源码运行 CLI
pnpm test           # 运行所有测试
pnpm build          # 构建
pnpm start doctor   # 运行构建后的 CLI
pnpm check          # 类型检查 + 测试 + 构建
```

## License

[AGPL-3.0](LICENSE)

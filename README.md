# doki
Doki — put your coding agent to the test, on your own code.

Doki 用你自己仓库里的历史 commit 出题，让不同的编码 Agent 配置（宿主 × 模型 × 参数）来考试，按通过率、成本、速度对比，判断新配置是否达标。

- 产品逻辑：[docs/PRODUCT_DESIGN.md](docs/PRODUCT_DESIGN.md)
- 架构与开发约定：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 快速上手

需要 Node 24，以及至少一个已安装并登录的宿主：[Claude Code](https://docs.claude.com/en/docs/claude-code)（`claude`）或 [OpenCode](https://opencode.ai)（`opencode`）。Doki 自己不调用任何模型，所有调用都由宿主用你自己的账号发起。

Agent 默认在隔离器中运行，看不到本机的其他内容（源仓库、凭证、其他会话）：

- macOS：使用系统自带的 seatbelt，无需安装
- Linux：需要安装 bubblewrap，如 `sudo apt install bubblewrap`

目前还没有发布到 npm，从源码打包安装：

```bash
git clone https://github.com/shaunxu/doki && cd doki
corepack enable && pnpm install
pnpm pack:cli                       # 输出 dist/doki-cli-<版本>.tgz
npm install -g dist/doki-cli-*.tgz  # 安装 doki 命令
```

在要评估的仓库里：

```bash
doki doctor                 # 检查 git、宿主、隔离器，并提示下一步
doki init                   # 生成 .doki/ 和 doki.config.mts；确认其中的 testCommand
doki mine --verify          # 从历史 commit 中找候选题，并验证标准答案能让测试由失败变为通过
doki suite draft            # 分层挑选候选题
doki suite review           # 检查题面是否泄露答案，按需修改 .doki/draft.json
doki suite save bugfix      # 固定为题目集 bugfix@v1
doki run --suite bugfix --config claude-code --repeat 3   # 配置在 doki.config.mts 的 agents 中
doki baseline set --suite bugfix --config claude-code     # 设为基线
doki run --suite bugfix --config opencode --repeat 3
doki regress --suite bugfix --config opencode             # 与基线对比，判定是否达标
doki report --open          # 生成并打开 HTML 报表

# 重跑一轮并和之前比较：用 --round 给每轮命名
doki run --suite bugfix --config opencode --round r1
doki run --suite bugfix --config opencode --round r2      # 例如升级 Agent 之后
doki report --round r2 --against r1 --open
doki regress --suite bugfix --config opencode --round r2  # 只判定这一轮是否达标
```

`doki run` 开始前会根据历史运行预估费用和耗时，并请你确认；在脚本中用 `--yes` 跳过，用 `--max-cost 2` 限制预估费用（美元）。

任何时候都可以运行 `doki doctor` 查看下一步该做什么。

## 开发

需要 Node 24 和 pnpm（`corepack enable` 会按 `packageManager` 字段自动获取）。Agent 默认在隔离器中运行：Linux 上用 bubblewrap，需要安装 `bubblewrap`（如 `sudo apt install bubblewrap`）；macOS 上用系统自带的 seatbelt（`sandbox-exec`），无需安装。隔离器的测试在本机能用时运行（没有时跳过，CI 在 Ubuntu 和 macOS 上都必须通过）；`pnpm dev doctor` 会显示隔离器能否使用。

```bash
pnpm install
pnpm dev doctor     # 从源码运行 CLI
pnpm test           # 运行所有测试
pnpm build          # 构建
pnpm start doctor   # 运行构建后的 CLI
pnpm check          # 类型检查 + 测试 + 构建
pnpm pack:cli       # 打包可独立安装的 CLI（工作区内的包一并打入）
pnpm smoke:cli dist/doki-cli-*.tgz   # 安装打包结果并在临时仓库中试运行
```

## License

[AGPL-3.0](LICENSE)

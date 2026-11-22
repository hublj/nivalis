# Tasks: 彻底移除 pi-desktop 标识

依赖顺序执行；每步完成后更新 TodoWrite。

## T1 数据目录与迁移（TS）
- [x] `data-paths.ts`：`.xueer`/`.xueer-dev`、legacy 常量、`legacyDataDir()`、`XUEER_DATA_DIR`/`XUEER_DEV` 兼容读取
- [x] 新增 `storage/legacy-data-root.ts`：偏好路径改写 + agent/modes 复制
- [x] `installation.ts`：env 兼容、目录 rename、托管存储清理、导出前迁移
- [x] `storage/bootstrap.ts`：调用偏好迁移、临时 session 改名
- [x] `index.ts`：发布 `XUEER_DATA_DIR`

## T2 Rust 路径
- [x] `main.rs`：默认 `~/.xueer`，env 新旧兼容
- [x] `domains_capture.rs`：全局 AGENTS.md → `~/.xueer/agent/AGENTS.md`
- [x] `session_worktrees/probe.rs`：`BRANCH_NAMESPACE = "xueer"`

## T3 agent-runtime / 模式目录
- [x] `native-pi-session.ts` 两处默认 agentDir → `~/.xueer/agent`
- [x] `custom-system-prompt.ts` → `~/.xueer/agent`
- [x] `mode-catalog.ts` → `~/.xueer/modes`

## T4 远程 pi-host 路径
- [x] bootstrap-script / supervisor / provider-sync / ssh-artifact-transfer → `$HOME/.xueer/pi-host`

## T5 全量机械替换
- [x] 运行一次性脚本（多轮有序替换，保留外部仓库 slug 与历史 ADR）
- [x] `Cargo.toml` bin 名 → `xueer-host-core`
- [x] `app-update.yml` owner/repo/cache
- [x] mac 权限文案中文侧 → 雪儿
- [x] `auto-update.test.mjs` 断言对齐当前 build 配置

## T6 依赖与构建修复
- [x] `pnpm install --offline`
- [x] `pnpm build:js`
- [x] `pnpm --filter @xueer/desktop typecheck`
- [x] 定向 `pnpm -r --if-present test`（桌面端非环境项全绿）
- [x] `cargo fmt --check` + `cargo test -p host-core --locked`（仅剩 Windows/CRLF/curl 环境项）+ `cargo clippy`

## T7 版本与 changelog
- [x] 全表面版本 → 0.27.2
- [x] 9 语言 changelog 各 1 条
- [x] `pnpm check:release-docs`
- [x] 当前 spec 文档同步（`01-product-scope.md`、`01-ipc-protocol.md` 等）

## T8 打包验证
- [x] `pnpm --filter @xueer/desktop run dist:win`
- [x] 校验产物无 `pi-desktop`、二进制为 `xueer-host-core.exe`（asar 内 `@xueer/desktop@0.27.2`、`xueer.desktop`）
- [x] 迁移逻辑由 `development-profile.test.mjs` 覆盖（目录 rename、偏好改写、agent 复制）

## T9 收尾
- [x] 全仓 grep 复核（`@pi-desktop` 0 处、`pi-desktop-host-core` 0 处；仅保留迁移兼容与第三方仓库地址）
- [x] 输出交付报告（改动面、验证结果、风险）

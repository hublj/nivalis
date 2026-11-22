# Spec: 彻底移除 pi-desktop 标识（含目录）

Status: Draft for approval
Date: 2026-11-23
Scope: 用户可见名称 + 文件系统路径 + 内部标识（用户已确认「连内部标识一起改」）

## 1. Problem

安装 0.27.1 后，删除的 `C:\Users\yaoyang\.pi-desktop` 在启动时被自动重建；同一时间
`C:\Users\yaoyang\.pi` 也被重建。产品名是「雪儿」，但数据目录、agent 配置目录仍用
`pi-desktop` / `pi`，这是当前必须修的核心问题。

根因（已核实）：

- `apps/desktop/electron/main/data-paths.ts`：`INSTALLATION_DATA_DIR_NAME = ".pi-desktop"`、
  `DEVELOPMENT_DATA_DIR_NAME = ".pi-desktop-dev"`。
- `crates/host-core/src/main.rs:78`：默认 `~/.pi-desktop`，只读 `PI_DESKTOP_DATA_DIR`。
- `packages/agent-runtime/src/native-pi-session.ts:417,585`：默认 agentDir
  `~/.pi/agent`，`sidecar.ts:66` 无参调用 → 运行时读写 `~/.pi/agent`（auth/models/settings/trust/sessions）。
- `crates/host-core/src/config_sync/domains_capture.rs:445`：全局指令
  `~/.pi/agent/AGENTS.md`（会被写入）。
- `apps/desktop/electron/main/runtime/mode-catalog.ts:38`：`~/.pi/modes`（写入）。
- `packages/agent-runtime/src/custom-system-prompt.ts:45`：`~/.pi/agent`。
- 远程 pi-host 路径 `$HOME/.pi-desktop/pi-host`（bootstrap / supervisor / provider-sync / ssh transfer）。
- 内部标识：`@pi-desktop/*`（1617）、`PI_DESKTOP_*`（700）、`pi-desktop`（3554）、
  `PI-Desktop`（833）、`pi-desktop-host-core`（97）、IPC 前缀 `pi-desktop/`、git 分支命名空间
  `pi-desktop`、deep-link scheme `pi-desktop`、MCP server 名 `pi-desktop`。

## 2. Decisions（已与用户确认）

| 项 | 决定 |
| --- | --- |
| 数据目录 | `~/.xueer`；开发态 `~/.xueer-dev`（ASCII，隐藏目录） |
| 旧目录 | 首次启动 `~/.pi-desktop` → `~/.xueer`、`~/.pi-desktop-dev` → `~/.xueer-dev` 原子 rename；目标已存在则不动 |
| agent 配置 | `~/.xueer/agent`；mode 目录 `~/.xueer/modes` |
| `~/.pi` 旧内容 | **复制**（不移动）`~/.pi/agent`、`~/.pi/modes` 到新位置，保留 pi CLI 自己的目录 |
| 包作用域 | `@pi-desktop/*` → `@xueer/*` |
| 环境变量 | `PI_DESKTOP_*` → `XUEER_*`；数据目录读取保留旧名兼容：`XUEER_DATA_DIR ?? PI_DESKTOP_DATA_DIR`，`XUEER_DEV ?? PI_DESKTOP_DEV` |
| Rust 二进制 | `pi-desktop-host-core` → `xueer-host-core`（Cargo 包名 `host-core` 不变） |
| IPC 前缀 | `pi-desktop/` → `xueer/` |
| 其它内部标识 | git worktree 分支命名空间 `xueer`、deep-link `xueer://`、MCP server `xueer`、`x-opencode-client: xueer`、CSS `xueer-overlays`、`desktopName: xueer.desktop`、根包名 `xueer` |
| 自动更新 | `resources/app-update.yml`：owner `xueer`、repo `pai`、cache `@xueerdesktop-updater` |
| 版本 | 0.27.2，9 语言 changelog 各 1 条 |

### 明确不改（保留契约/兼容）

- 工作区内的 `<project>/.pi/{plan,goal,prompts}`：项目级产物契约，不是主目录残留。
- `apps/desktop/electron/main/importers/{model-config,pi}.ts` 读取 `~/.pi`：pi CLI 导入功能，只读。
- `apps/pi-host` 包名/目录、上游 `PI_CODING_AGENT_DIR` 环境变量。
- 历史记录：`docs/adr/**`、`docs/spec/08-meta/decisions-log.md` 不做文本替换。
- 安装包英文 executable/artifact 名 `Pai`（初始提交既有，非本次目标）。

## 3. Exact changes

### 3.1 数据路径与迁移（TS）

- `apps/desktop/electron/main/data-paths.ts`
  - `INSTALLATION_DATA_DIR_NAME = ".xueer"`、`DEVELOPMENT_DATA_DIR_NAME = ".xueer-dev"`。
  - 新增导出 `LEGACY_INSTALLATION_DATA_DIR_NAME = ".pi-desktop"`、`LEGACY_DEVELOPMENT_DATA_DIR_NAME = ".pi-desktop-dev"`。
  - 新增 `legacyDataDir(development: boolean, home = homedir()): string`。
  - `desktopDataDir` 读取 `process.env.XUEER_DATA_DIR ?? process.env.PI_DESKTOP_DATA_DIR`；
    `development` 默认 `XUEER_DEV === "1" || PI_DESKTOP_DEV === "1"`。
- `apps/desktop/electron/main/installation.ts`
  - `isDevelopmentBuild` 两个环境变量兼容读取。
  - `--pi-managed-storage` 分支同时清除 `XUEER_DATA_DIR` 与 `PI_DESKTOP_DATA_DIR`；单实例判断用合并后的 override。
  - 计算 `defaultDataDir` 后、`export` 完成前调用 `migrateLegacyDataDir()`：
    无 override 且新目录不存在且旧目录存在 → `renameSync`；失败 → `cpSync(recursive)`。
- 新增 `apps/desktop/electron/main/storage/legacy-data-root.ts`
  - `migrateLegacyStoragePreferences(file, defaults, legacy)`：持久化 `storage-location.json`
    的 `roots.data` / `backups[].data` 若等于 legacy 路径（Windows 忽略大小写）→ 改为 `defaults.data` 并写回。
  - `seedLegacyAgentConfig(home)`：`~/.xueer/agent` 缺失时 `cpSync(~/.pi/agent)`；
    `~/.xueer/modes` 缺失时 `cpSync(~/.pi/modes)`；全部 best-effort。
- `apps/desktop/electron/main/storage/bootstrap.ts`
  - `prepareStorage` 读取偏好后调用迁移函数，避免「旧默认路径不存在 → 弹恢复框 / 报错」。
  - 维护窗口临时 session 名 `pi-desktop-storage-` → `xueer-storage-`。
- `apps/desktop/electron/main/index.ts`：发布 `process.env.XUEER_DATA_DIR`。

### 3.2 Rust

- `crates/host-core/src/main.rs`：`XUEER_DATA_DIR` 优先、`PI_DESKTOP_DATA_DIR` 兼容，默认 `~/.xueer`。
- `crates/host-core/src/config_sync/domains_capture.rs:445`：`~/.xueer/agent/AGENTS.md`。
- `crates/host-core/src/session_worktrees/probe.rs`：`BRANCH_NAMESPACE = "xueer"`（错误文案同步）。

### 3.3 agent-runtime

- `native-pi-session.ts:417,585`：默认 `~/.xueer/agent`。
- `custom-system-prompt.ts:45`：`~/.xueer/agent`。
- `apps/desktop/electron/main/runtime/mode-catalog.ts:38`：`~/.xueer/modes`。

### 3.4 远程 pi-host

- `remote/pi-host-bootstrap-script.ts`、`remote/remote-host-supervisor.ts`、
  `remote/remote-provider-sync.ts`、`remote/ssh-artifact-transfer.ts`：
  `$HOME/.pi-desktop/pi-host` → `$HOME/.xueer/pi-host`（含正则与 mktemp 路径）。

### 3.5 全量机械替换（脚本执行）

按顺序，排除 `node_modules/.git/target/dist/out/release/dist-output/pnpm-lock.yaml`、
`docs/adr/**`、`docs/spec/08-meta/decisions-log.md`：

1. `.pi-desktop-dev` → `.xueer-dev`
2. `.pi-desktop` → `.xueer`
3. `@pi-desktop/` → `@xueer/`
4. `pi-desktop-host-core` → `xueer-host-core`
5. `pi-desktop-overlays` → `xueer-overlays`
6. `pi-desktop.desktop` → `xueer.desktop`
7. `PI_DESKTOP_` → `XUEER_`
8. `PI-Desktop` → `Xueer`（随后手工把 `package.json` mac 权限文案中文侧改「雪儿」）
9. `PI Desktop` → `Xueer`
10. `pi-desktop` → `xueer`

额外单点修正：

- `crates/host-core/Cargo.toml` `[[bin]] name = "xueer-host-core"`。
- `apps/desktop/package.json` 中 `extraResources` 二进制路径、`productName` 保持「雪儿」。
- `apps/desktop/resources/app-update.yml` owner/repo/cache。
- `apps/desktop/test/auto-update.test.mjs` 断言与当前 build 配置对齐（Pai 产物名 + xueer 包名）。
- `packages/i18n/**` 的 `branchNamespaceTaken` 文案随替换变为 `xueer`。
- i18n `builtinHint` 的 `~/.pi/modes` → `~/.xueer/modes`（由步骤 10 覆盖）。

### 3.6 版本与文档

- 0.27.2：根/各包 `package.json`、`Cargo.toml`、`APP_VERSION`、README。
- 9 语言 `packages/shared/src/changelog-*.ts` 各加 0.27.2 一条（数据目录迁移 + 全面改名）。
- `docs/spec/01-product/01-product-scope.md`、`03-runtime/01-ipc-protocol.md` 等当前事实同步。

## 4. Verification

1. `pnpm install --offline`（包名变更后重建 workspace 链接）。
2. `pnpm build:js`；`pnpm --filter @xueer/desktop typecheck`；`pnpm lint`。
3. `pnpm -r --if-present test`（至少 desktop `node --test test/*.test.mjs`、shared changelog/branding）。
4. `cargo fmt --check`；`cargo test -p host-core --locked`；`cargo clippy -p host-core --all-targets`。
5. `pnpm check:release-docs`。
6. `rg "pi-desktop|PI-Desktop"` 在源码/配置/当前 spec 中应为 0（历史 ADR 除外）。
7. 重建 `pnpm --filter @xueer/desktop run dist:win`；确认产物中无旧名，二进制为
   `xueer-host-core.exe`。
8. 手动：删除 `~/.xueer`、`~/.pi-desktop`、`~/.pi` 后启动，确认只创建 `~/.xueer`
   （含 `agent/`），且旧数据可被迁移。

## 5. Risks

- 包名批量改名后若 `pnpm install` 失败，构建会整体阻塞 → 先离线安装验证，再继续。
- 远程 pi-host 路径变更：已部署的远端旧目录不会自动迁移，需重新执行远程初始化。
- `app-update.yml` 指向 `xueer/pai`，若该仓库无 release，自动更新将表现为「无更新」。
- `~/.pi/agent` 复制可能较大（含 sessions），仅首次执行。
- 历史 ADR 保留旧名，属有意为之。

## 6. Approval

确认后按 `tasks.md` 顺序执行；未授权不提交 git。

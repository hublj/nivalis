# 清单 · @dlyzzt/pi-desktop 的 Git 能力

> **本批 4 个参考项目中的第 3 份独立清单**
> **调研根目录**：`E:/pi/pi-desktop-main.zip` → 解压副本 `C:/Users/yaoyang/AppData/Local/Temp/pi-scan/pi-desktop-main`
> **调研日期**：2026-11-25 · **调研方式**：子代理（hy4flash-free）逐文件阅读 + 主控抽查复核（`src/shared/git-status.ts:3` `parseGitStatusPorcelain` 签名已核对无误）
> **本文档只讲 Git**
>
> ⚠️ **注意区分同名项目**：这一份是 **dlyzzt** 的 `@dlyzzt/pi-desktop`（0.5.2，pure Electron），
> **不是**主人自己的 pi-desktop（PI-Desktop 0.24.0-beta.1，packages/crates 全栈，Xueer 是它的改名版）。
> 第三份同名项目见 `清单-pi-desktop-alpha.md`。

---

## 一、身份卡

| 项 | 值 | 证据 |
|---|---|---|
| 包名 | `@dlyzzt/pi-desktop` | `package.json` |
| 版本 | **0.5.2**（private） | `package.json:3` |
| 描述 | Pi Agent Desktop — pure Electron desktop app for the pi coding agent | `package.json` |
| 形态 | 单包（src/ native/ build/ scripts/ images/），有 `.husky` | 目录实测 |
| 技术栈 | TS 5.x ESM · React 19.2 · Vite 6 · Tailwind 4 · **Electron 43.1.1** · electron-builder 26.15.6 · tsup 8.5.1 · Rust 1.96.1（Windows 托管进程 helper） | `package.json` |
| AI 内核 | `@earendil-works/pi-coding-agent` 1.5.2 / `pi-ai` 1.5.2 / `pi-agent-core` 1.5.2（override 钉死） | `package.json:72-74,103` |
| 代码量 | src + scripts **576 个 TS/TSX / 121074 行**；**404 个 .test.mjs** | 实测 |
| **Git 实现规模** | 约 330 行（`src/shared/worktree.ts` 为主）+ status 解析 | 子代理实测 |

**一句话**：应用整体是成品（CI/测试/文档/跨平台打包全齐），但 **Git 子系统只有 5 个原子能力**（status / ls-files / rev-parse / worktree add-remove-list），无提交与历史工作流，**Git 维度接近玩具级**。

---

## 二、Git 能力全清单

| 功能 | 有/无 | 文件:行号 | 函数 | 实现方式 |
|---|---|---|---|---|
| **执行抽象层** | 有 | `src/shared/worktree.ts:14-44` | `GitCommandRunner` 接口 + `defaultGitCommandRunner.run()` | 外部 git 二进制 |
| **status** | 有 | `src/shared/worktree.ts:119-138` | `getGitStatus()` | 二进制 |
| status 解析 | 有 | `src/shared/git-status.ts:3-43` | `parseGitStatusPorcelain()` | 纯解析 |
| 文件枚举 | 有 | `src/shared/worktree.ts:110-117` | `listGitFiles()` | 二进制 |
| 项目解析 | 有 | `src/shared/worktree.ts:159-215` | `resolveProject()` | 二进制 |
| **worktree 列表** | 有 | `src/shared/worktree.ts:231-269` | `listWorktrees()` | 二进制 |
| **worktree 创建** | 有 | `src/shared/worktree.ts:275-312` | `addWorktree()` | 二进制 |
| **worktree 删除** | 有 | `src/shared/worktree.ts:314-326` | `removeWorktree()` | 二进制 |
| runner 换成 toolchain | 有 | `src/agent-host/toolchain-git.ts:5-33` | `createToolchainGitRunner()` / `installToolchainGitRunner()` | 托管二进制 |
| git 二进制探测 | 有 | `src/main/toolchains/probes/capabilities.ts:129-145` | `probeGit()` | 二进制 |
| PortableGit 安装 | 有 | `src/main/toolchains/portable-git-installer.ts:67-107` | `extractPortableGitSfx()` | 官方 Git SFX |
| init | 弱（仅探针/测试） | `capabilities.ts:134`、`src/smoke/host-checks.ts:187` | — | 非产品功能 |
| add | 弱（仅 smoke） | `src/smoke/host-checks.ts:189` | — | 非产品功能 |
| commit | 未找到 | — | — | — |
| log | 未找到 | — | — | 全项目 `git log` 零命中 |
| diff | 未找到 | — | — | `syntax-highlight-data.ts:13` 的 `patch:"diff"` 是语法高亮，非 git |
| branch | 弱（worktree 附带） | `worktree.ts:256-260` | — | 仅 `worktree add -b` / 解析 `refs/heads/` |
| push / PR | 未找到 | — | — | 零命中 |
| 变更树 UI | 弱 | `src/renderer/components/FileExplorer.tsx:336-380` | — | 只有计数摘要，**无逐文件标记** |
| 提交历史图 | 未找到 | — | — | — |
| AI 起草 commit message | 未找到 | — | — | `commit message`/`commitMessage` 零命中 |
| 敏感文件拦截 | 未找到 | — | — | 见第四节 |
| 撤销回滚 | 未找到 | — | — | 无 revert/reset/restore，仅 `removeWorktree(force)` |
| 检查点快照 | 未找到（Git 语义） | `execution-recovery-checkpoint.ts:4` | — | 那是 SIGKILL 恢复测试，与 Git 无关 |

### 2.1 执行抽象（**值得抄的形状**）

```ts
// src/shared/worktree.ts:24-34
const defaultGitCommandRunner: GitCommandRunner = {
  async run(cwd, args, options) {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: options.timeout, maxBuffer: options.maxBuffer,
      encoding: "utf8", env: options.env,
    });
    return { stdout: String(stdout) };
  },
};
```

### 2.2 status（**值得抄的数据模型**）

```ts
// src/shared/worktree.ts:119-125
export async function getGitStatus(cwd: string): Promise<GitStatusResult> {
  try {
    const [branchRaw, status] = await Promise.all([
      git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
      gitRaw(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
    ]);
    return parseGitStatusPorcelain(status, branchRaw && branchRaw !== "HEAD" ? branchRaw : null);
  } catch { /* 返回 isGit:false 空结构 */ }
}
```

### 2.3 worktree 创建（分支存在与否分流）

```ts
// src/shared/worktree.ts:290-311
  let branchExists = false;
  try {
    await git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${trimmed}`]);
    branchExists = true;
  } catch { branchExists = false; }
  try {
    if (branchExists) {
      await git(repoRoot, ["worktree", "add", "--", worktreePath, trimmed]);
    } else {
      await git(repoRoot, ["worktree", "add", "-b", trimmed, "--", worktreePath]);
    }
  } catch (error) { throw new Error(extractGitError(error)); }
  allowFileRoot(worktreePath);
  invalidateProjectCache();
```

---

## 三、★ 它怎么用 pi-agent-core / pi-ai（"把 Git 做成 AI 固化工具"的落地参考）

**关键结论：这个项目没有 git 专用工具。Git 能力来自 `vcs.git` capability 被注入 toolchain 执行上下文的 PATH，模型通过 Bash 工具按需调 `git`。**

### 3.1 注册给 agent 的工具（`src/agent-host/desktop-session-tools.ts:25-79`）

```ts
import { createBashToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";
// ...
    return [
      history.tool(),
      createBashToolDefinition(cwd, bashOptions),
      ...(platform === "win32" ? [createDesktopPowerShellTool(...)] : []),
      ...createDesktopSearchToolDefinitions(cwd, context, runtime),
      ...createBrowserToolDefinitions(),
      ...createHerdrToolDefinitions(...),
      ...createManagedProcessToolDefinitions(...),
    ] as ToolDefinition[];
  let current = new Map(definitions(executionContext).map((tool) => [tool.name, tool]));
  const customTools = [...current.values()].map((tool) => ({
    ...tool, execute: (...args) => current.get(tool.name)!.execute(...args),
  })) as NonNullable<CreateAgentSessionFromServicesOptions["customTools"]>;
```
注册给模型的是 Bash / PowerShell / 搜索 / 浏览器 / Herdr / 托管进程 —— **没有 git tool**。

### 3.2 tool schema 定义位置

- `ToolDefinition` 类型来自 `@earendil-works/pi-coding-agent`（外部依赖）；**本项目内没有 git tool 的 schema**
- 工具可见性/可用性声明：`src/shared/tool-presets.ts:16-38`
  ```ts
  export const PRESET_DEFAULT: string[] = ["read", "bash", "edit", "write"];
  export const CODING_FULL_TOOLS = ["bash", "read", "edit", "write", "grep", "find", "ls"];
  ```
- `vcs.git` 只是 **capability id**，不是模型可见工具（`src/shared/toolchains/types.ts:1-18`）：
  ```ts
  export const TOOL_CAPABILITY_IDS = ["shell.bash", "shell.powershell", "vcs.git", "js.node", ...] as const;
  ```

### 3.3 对我们的直接启示

> 在这个架构里落地"AI 固化 Git 工具"的方式是：**新增一个 `ToolDefinition`（typebox schema）+ 注入 `customTools` 数组**，执行时走 `toolchainRuntime.exec("vcs.git", ...)` —— **而不是改 pi-agent-core**。
>
> 这印证了我们把 Git 挂在 Xueer 自有 `builtin_tool_defs()` + `fixed-tool-declarations.ts` 的路线是对的：**不必改上游 pi-agent-core，在宿主侧自己声明工具即可。**

---

## 四、执行层与安全

### 4.1 执行方式

**外部二进制，无内嵌库**（依赖里没有 isomorphic-git / simple-git / libgit2 / nodegit）。两条 runner：

1. 默认 `src/shared/worktree.ts:26` → `execFileAsync("git", ["-C", cwd, ...args], ...)`
2. Host 启动后全局替换：`src/agent-host/index.ts:23` → `installToolchainGitRunner()` → `src/agent-host/toolchain-git.ts:8`
   ```ts
   const result = await runtime.exec("vcs.git", ["-C", cwd, ...args], {
     cwd, intent: "git-operation", env: options.env,
     timeout: options.timeout, maxBuffer: options.maxBuffer,
   });
   ```

### 4.2 命令白/黑名单

- **Git 子命令无白名单/黑名单**。`exec()` 直接透传 args（`toolchain-runtime.ts:328`）
- 业务调用点 args 都是硬编码常量，但 **Bash 工具（模型可调用）不受限**，可执行任意 git 子命令
- 存在的"白名单"在 capability 层：`TOOL_CAPABILITY_IDS`（`types.ts:1-18`）

### 4.3 环境变量清理 —— **实质无效，比我们差**

- 通用工具环境有清理：`src/agent-host/tool-environment.ts:55-62` `sanitizeToolEnvironment()` 只剥凭据型键，**不剥任何 `GIT_*`**
- **且 Git 路径绕过了该清理**：`src/shared/worktree.ts:96,105` 传 `env: { ...process.env, LC_ALL: "C" }`，经 `toolchain-git.ts:11` → `toolchain-runtime.ts:321` 的 `{ ...context.nativeEnv, ...options.env }` **覆盖了已清理的 nativeEnv**
- 即：**git 继承完整 `process.env`**，没有任何 GIT_* 重定向防护

### 4.4 超时

`src/shared/worktree.ts:90-108`：`git()` / `gitRaw()` 均 `timeout: 10_000`，maxBuffer 1MiB / 20MiB。
RPC 层 `toolchain.getSnapshot/resolve` 15s（`toolchain-runtime.ts:157,160`）。
**无自定义错误码**（无 TIMEOUT 分类）。

### 4.5 安全设计

| 检查项 | 结论 | 证据 |
|---|---|---|
| `core.hooksPath` 禁用 | **未找到** | 零命中，git 调用无 `-c` 加固 |
| filter driver / `diff.external` / `gpg.program` | **未找到** | 零命中 |
| `core.fsmonitor` / `safe.bareRepository` | **未找到** | 零命中 |
| 敏感文件（.env/私钥）拦截 | **未找到** | `SENSITIVE_*` 只用于环境变量键名，非文件路径 |
| push 确认/预览/协议白名单 | **未找到** | 无 push 功能 |
| **路径授权** | **有（唯一实质防护）** | `src/agent-host/handlers/worktrees.ts:27-30,51-54,63-66,92`：`isFilePathAllowed()` / `assertPathAllowed()` / `FORBIDDEN` |
| **worktree 清理保护** | **有** | `handlers/worktrees.ts:67-74` 活跃进程检查；`:78-83` dirty 检查 + `CONFLICT`；UI 二次确认 `WorktreePicker.tsx:257-315` |
| **二进制来源校验** | **有** | `portable-git-installer.ts:83-86` Authenticode；`:56-64` 路径逃逸检查 |

> **结论：安全模型是"路径授权 + 二进制来源校验"，完全没有 git 配置劫持防护。** 恶意 `.git/config`（hooksPath / filter / gpg.program）会被正常执行。

---

## 五、架构分层

| 层 | 文件 | 一句话职责 |
|---|---|---|
| ① React UI | `src/renderer/components/sidebar/WorktreePicker.tsx:49-98` | 收集分支名/force 意图，发 RPC |
| ①' React UI | `src/renderer/lib/file-explorer-data.ts:33-43` | 目录加载时并发拉 `git.status` |
| ② IPC 客户端 | `src/renderer/lib/api-client.ts` → `src/preload/preload.ts` | 渲染进程经 contextBridge 调 `desktop:invoke` |
| ③ RPC 契约 | `src/contract/api.ts:269-290` | 声明 `worktrees.list/create/remove`、`git.status` 参数与返回类型 |
| ④ Agent Host handler | `src/agent-host/handlers/worktrees.ts:23-95` | 路径授权、活跃进程/dirty 检查、调共享层 |
| ⑤ 领域逻辑 | `src/shared/worktree.ts:159-326` | 项目解析、worktree 生命周期、git 命令拼装 |
| ⑥ runner 适配 | `src/agent-host/toolchain-git.ts:5-18` | 把通用 git 调用路由到 `vcs.git` capability |
| ⑦ toolchain 运行时 | `src/agent-host/toolchain-runtime.ts:287-333` | 解析可执行文件、注入 PATH/env、execFile、超时 |
| ⑧ 进程 | `child_process.execFile` | 执行系统 git 或 PortableGit 二进制 |

**常量证据**：`src/agent-host/index.ts:23-27` 在 Host 启动时全局替换 runner。

---

## 六、是不是成品

| 维度 | 证据 | 判定 |
|---|---|---|
| 版本号 | 0.5.2（private） | ✅ |
| 发版记录 | `.github/workflows/build-desktop.yml:456-537` release-contract 校验 tag/版本一致性；`:1122-1196` 创建 draft release；`:394-407` 引用历史版本 v0.1.10 升级测试。**无 CHANGELOG** | ✅ 有 CI 发版，无变更日志 |
| 测试覆盖 | src+scripts 下 **404 个 .test.mjs**；Git 专项：`src/shared/worktree.test.mjs`、`src/shared/git-status.test.mjs`、`src/agent-host/toolchain-git.test.mjs`、`src/main/toolchains/portable-git-installer.test.mjs` | ✅ 高 |
| 文档 | README 25.7KB / README.en 29.2KB / THIRD_PARTY_NOTICES 20.9KB；README:139 "原生选择项目目录，管理 Git 分支与 Worktree"、:142 "Git 状态感知" | ✅ 宣称与实现一致 |
| CI | `build-desktop.yml`（1197 行）：4 平台测试、smoke、E2E、Rust 供应链审计、签名公证、SBOM | ✅ 完整 |
| 代码量 | 576 个 TS/TSX / 121074 行 | ✅ 大型 |

> **结论：应用整体 = 成品；Git 子系统 = 半成品**（仅 5 个原子能力，无提交与历史工作流，无 Git 安全加固）。用"Git 功能"维度衡量，它接近玩具级。

---

## 七、数据模型（**最值得抄的一块**）

```ts
// src/shared/api-types.ts:26-41
export interface GitStatusEntry {
  path: string;
  index: string;
  workingTree: string;
}

export interface GitStatusResult {
  isGit: boolean;
  branch: string | null;
  clean: boolean;
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
  entries: GitStatusEntry[];
}
```

```ts
// src/shared/worktree.ts:55-71
export interface ProjectInfo {
  projectRoot: string;
  branch: string | null;
  isWorktree: boolean;
  isTopLevel: boolean;
}
export interface WorktreeInfo {
  path: string;
  branch: string | null;
  isMain: boolean;
}
```

- `src/contract/api.ts:269-290`：`worktrees.list` 返回 `{ worktrees, projectRoot, isGit, isTopLevel }`；`git.status` 直接返回 `GitStatusResult`
- **冲突码表**：`src/shared/git-status.ts:20` → `["DD","AU","UD","UA","DU","AA","UU"]`
- 历史/提交/diff 数据结构：**未找到**

---

## 八、与 Xueer 逐项差异

| 能力项 | 本项目 | Xueer 现状 | 差距 |
|---|---|---|---|
| 执行层加固 | **无** | `git.rs` 364 行唯一出口；hooks 禁用、fsmonitor 清空、safe.bareRepository | **我们领先**；它配置劫持面完全敞开 |
| 命令白/黑名单 | 无 | 需求存在（我方缺口） | 双方都缺 |
| 环境变量清理 | **弱/实质无效** | 清 10 个 `GIT_*` | **它比我们差**：Git 路径 `{...process.env}` 覆盖了清理结果 |
| 超时 | 有（弱，固定 10s） | 120s + TIMEOUT 错误码 | 我们更适合长操作 |
| 并发锁 | **无** | worktree registry / repo_lock | **我们领先**（它并发 create/remove 有竞态） |
| init | 弱（探针） | ADR 0273 检出建项目 | 双方都不是产品功能 |
| **status** | **有（结构化）** | 无结构化 | **它领先** |
| add | 弱（仅 smoke） | 无 | 双方都缺 |
| commit | 未找到 | 无 | 双方都缺 |
| log / diff | 未找到 | 无 | 双方都缺 |
| branch | 弱（worktree 附带） | worktree lifecycle 完整 | 我们更全；它无独立切换/删除 API |
| **worktree** | 有（约 330 行：add/remove/list/解析） | **5522 行全套**（含 merge/delegate/registry/probe/repo_lock） | **我们大幅领先**；但它的 UI 切换器 + 活跃进程/dirty 冲突提示值得参考 |
| push / PR | 未找到 | 无 | 双方都缺 |
| 变更树 UI | 弱（只有计数摘要） | 无 | 它略领先，可作最小参考 |
| 历史图 | 未找到 | 无 | 双方都缺 |
| AI 起草 message | 未找到 | 无 | 双方都缺；它有现成"调模型 + customTools"通道，补工具比 Xueer 侧更轻量 |
| 敏感拦截 | 未找到（Git 路径） | 无 | 双方都缺 |
| 撤销回滚 | 未找到 | 无 | 双方都缺 |
| 快照 checkpoint | 未找到（Git 语义） | 无 | 双方都缺 |
| **结构化数据模型** | **有** | 无 | **它明显领先** |
| AI 固化工具接入方式 | Bash + capability PATH 注入 | `builtin_tool_defs()` 9 工具零 git；声明在 `fixed-tool-declarations.ts` | 它的 `ToolDefinition[] + customTools` 注册法**更轻**，但它没有真正的 git tool schema |

---

## 九、结论

### ① 值得抄（3 项）

1. **结构化 status 数据模型** —— `src/shared/api-types.ts:26-41` + `src/shared/git-status.ts:3-43`：`porcelain=v1 -z` 解析，含 rename/copy 双记录与 7 种冲突码（`DD AU UD UA DU AA UU`）。**直接补我们"结构化 status"缺口。**
2. **Git runner 可替换抽象** —— `GitCommandRunner` 接口（`worktree.ts:20-44`）+ toolchain 注入（`toolchain-git.ts`）：便于接我们自己的硬化执行器而不动业务代码。
3. **worktree 冲突 UX** —— 活跃进程占用 + dirty 检测返回 `CONFLICT/detail.dirty`，前端二次确认 force（`handlers/worktrees.ts:67-83`、`WorktreePicker.tsx:257-315`）。

### ② 必须重写（4 项）

1. **执行层** —— 10s 超时、无错误码、无配置劫持防护、GIT_* 被完整继承：必须换成我们 `git.rs` 的 hardened 出口。
2. **模型可见工具接入** —— 它走 Bash 放权；我们要**显式 `git_*` ToolDefinition + 固定声明**，不能靠"PATH 里有 git"。
3. **并发锁** —— 它无锁，我们的 `repo_lock` 必须保留。
4. **worktree 生命周期** —— merge/delegate/registry 在它完全缺失，我们已有，不能反向退化。

### ③ 可砍（5 项）

1. `probeGit()` 的四步 init/status/worktree 探针（`capabilities.ts:129-145`）—— 我们有 `probe` 且更全
2. **PortableGit SFX 安装器**（`portable-git-installer.ts:67-107`）—— **与我们"零安装、用系统已有的"铁律直接冲突，坚决不抄**
3. 60s 项目缓存 + revision 失效（`worktree.ts:73-88,159-215`）—— 我们的 registry 已是权威源
4. `resolveProject` 的 worktree 分组推断（`worktree.ts:151-157`）—— 我们有 `session_worktrees/` 专用模块
5. 全部 UI 组件（WorktreePicker / FileExplorer 状态条）—— Xueer 是 CLI/agent-runtime 架构，无可复用渲染层

# 清单 · percho 的 Git 能力

> **本批 4 个参考项目中的第 2 份独立清单**
> **调研根目录**：`E:/pi/percho-main.zip` → 解压副本 `C:/Users/yaoyang/AppData/Local/Temp/pi-scan/percho-main`
> **调研日期**：2026-11-25 · **调研方式**：子代理（hy4flash-free）逐文件阅读 + 主控抽查复核（`git.ts` 行数 67 行、`git.ts:7` 函数头、desktop 版本 0.6.6 已核对无误）
> **本文档只讲 Git**

---

## 一、身份卡

| 项 | 值 | 证据 |
|---|---|---|
| 项目名 | `percho` | `package.json` name=percho |
| 版本 | 根 0.1.0 / **desktop 0.6.6** | `package.json:4`、`packages/desktop/package.json:4` |
| 描述 | Desktop GUI for the Pi coding agent, built with Electron | `package.json` |
| 形态 | npm workspaces monorepo：`packages/{backend,desktop,shared}` | `package.json:13-15` |
| 技术栈 | TS 5.9 · React 19.2.8 · Tailwind 4 · Vite 7 · electron-vite · **Electron 43.3.0** · zustand 5 · Vitest 3.2 · Biome 2.4 | 各 package.json |
| AI 内核 | `@earendil-works/pi-coding-agent` 1.5.1 | `package.json` |
| **Git 实现规模** | **仅 67 行**（`packages/backend/src/git.ts`），测试 91 行 | 实测 |
| 代码量 | 源码 733 个 ts/tsx ≈ 117294 行，测试 ≈ 34133 行 | 实测 |

**一句话**：项目本身是成品，但**它的 Git 只有 67 行、3 个 API** —— 只解决"看分支、切分支"，不构成版本控制系统。

---

## 二、Git 能力全清单

| 功能 | 有/无 | 文件:行号 | 函数 | 怎么实现 |
|---|---|---|---|---|
| 当前分支 | 有 | `packages/backend/src/git.ts:29` | `getGitBranch` | 调系统 git：`symbolic-ref` → 失败回退 `rev-parse` |
| 分支列表 | 有 | `packages/backend/src/git.ts:42` | `listGitBranches` | `for-each-ref --format=%(refname:short) refs/heads/` |
| 切换本地分支 | 有 | `packages/backend/src/git.ts:52` | `checkoutBranch` | `check-ref-format` → `show-ref --verify` → `checkout --no-guess` |
| 仓库根探测 | 有（内部） | `packages/backend/src/tools/channels/project.ts:9` | `resolveChannelProject` | `git rev-parse --show-toplevel` |
| subagent 只读白名单 | 有 | `packages/backend/src/tools/subagent/policy.ts:8,43` | `READ_ONLY_GIT_COMMANDS` / `forbiddenGitCommand` | 文本解析拦截 bash 里手敲的 git |
| 变更树 UI | 有（**但不是 git**） | `packages/desktop/src/renderer/src/components/diff/DiffSidebar.tsx:123` | `DiffSidebar` | 从**会话消息**派生，不读 git 工作区 |
| init / status / add / commit / log / git diff / worktree / push / PR / 历史图 / AI 起草 message / 敏感拦截 / 撤销回滚 / 检查点快照 | **全无** | — | — | 未找到 |

### 2.1 唯一执行器（67 行的全部）

```ts
// packages/backend/src/git.ts:7（已实测核对）
async function git(cwd: string, args: string[], timeout = 5000): Promise<string> {
	const env = { ...process.env };
	for (const key of [
		"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
		"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
	]) delete env[key];
	try {
		return (await exec("git", args, { cwd, env, timeout, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.trim();
	} catch (error) {
		const failure = error as Error & { stderr?: string; code?: string | number };
		throw Object.assign(new Error(failure.stderr?.trim() || failure.message), { code: failure.code });
	}
}
```

### 2.2 分支切换的防注入三件套（值得抄）

```ts
// packages/backend/src/git.ts:52-66
export async function checkoutBranch(cwd: string, branch: string): Promise<string> {
	if (typeof branch !== "string" || !branch || branch === "HEAD" ||
		branch.startsWith("-") || branch.length > 4096 || branch.includes("\0"))
		throw new Error("Invalid local branch name");
	await git(cwd, ["check-ref-format", `refs/heads/${branch}`]);
	await git(cwd, ["show-ref", "--verify", `refs/heads/${branch}`]);
	// Never guess, reset, clean, or remove locks; Git reports conflicting work directly.
	await git(cwd, ["checkout", "--no-guess", branch, "--"], 15000);
	return (await getGitBranch(cwd)) ?? branch;
}
```

### 2.3 subagent 只读白名单（写法值得抄）

```ts
// packages/backend/src/tools/subagent/policy.ts:8,43
export const READ_ONLY_GIT_COMMANDS = [
	"status", "diff", "log", "show", "blame",
	"rev-parse", "ls-files", "shortlog", "grep",
] as const;

export function forbiddenGitCommand(command: string): string | undefined {
	for (const candidate of collectBashCandidates(command).flatMap(splitShellSegments)) {
		const tokens = /* 词法切分 */ [];
		if (basename(tokens[0] ?? "") !== "git") continue;
		if (tokens.slice(1).some((t) => /^-[cC]|^--(?:git-dir|work-tree)(?:=|$)/.test(t))) return candidate;
		if (!READ_ONLY_GIT_COMMANDS.some((name) => name === tokens[1])) return candidate;
	}
}
```
> 能识别 `;` `&&` 串联和 `-c` / `--git-dir` / `--work-tree` 绕过。注意：这是**约束 Bash 工具里手敲的 git**，不是 percho 提供 git 功能。`tools/subagent/prompt.ts:15` 明确写 "Do not spawn subagents, create commits, switch branches"。

### 2.4 "变更树 UI"的真相

```ts
// packages/desktop/src/renderer/src/components/diff/DiffSidebar.tsx:161
const turnChanges = useMemo(() => (messages ? deriveTurnChanges(messages) : EMPTY_TURNS), [messages]);
```
`packages/shared/src/transcript/turn-files.ts:93` 的 `deriveTurnChanges` 只解析 `edit`/`write` 工具调用的 `args.path` 与 `tool.diff`（`turn-files.ts:45` `FILE_TOOL_NAMES = new Set(["edit","write"])`）—— **与 `git status` / `git diff` 无关**。

---

## 三、执行层

| 项 | 结论 | 证据 |
|---|---|---|
| 执行方式 | 系统 git 二进制，`execFile` + promisify；**无 libgit2 / isomorphic-git / nodegit / simple-git 依赖** | `git.ts:1-4` |
| 命令白/黑名单 | **执行器层无**（args 全硬编码）；subagent 层有只读白名单 9 项 + 禁 `--git-dir`/`--work-tree`/`-c` | `policy.ts:8,51` |
| 环境变量清理 | 有，但只删 **7 个** `GIT_*`（`git.ts:9-18`）；另一处 `resolveChannelProject` 删**全部** `GIT_*` 前缀 + `LC_ALL=C` | `tools/channels/project.ts:11-13` |
| 超时 | 默认 5000ms，checkout 单独 15000ms，仓库根探测 5000ms | `git.ts:7,65`、`project.ts:20` |
| 并发锁 | **无**。UI 仅用 `changing` state 防连点 | `ProjectBranchPicker.tsx:150,216-223` |
| 错误语义 | stderr 塞进 `Error.message` + 透传 code；**无稳定错误码**（对比我们的 `WORKTREE_GIT_*`） | `git.ts:23-26` |

---

## 四、安全设计

| 检查项 | 结论 |
|---|---|
| `core.hooksPath` 禁用 | **未找到**（全 src 无 hooksPath / git config 调用） |
| filter driver / `diff.external` / `gpg.program` 禁用 | **未找到** |
| `core.fsmonitor` 清空 / `safe.bareRepository=explicit` | **未找到** |
| 仓库重定向劫持防护 | **有（部分）**：删 7 个 `GIT_*`（`git.ts:9-18`）/ 全量 `GIT_*`（`project.ts:12`）+ 分支名校验 + `--no-guess` |
| 敏感文件（.env、私钥）拦截 | **未找到**（`PROTECTED_STATE_FILENAMES` 保护的是 percho 自己的 `permissions.json`/`auth.json`/`model-prefs.json`/`workspaces.json`，不是 git 内容闸门） |
| push 确认/预览/协议白名单 | **未找到**（无 push 功能） |
| 分支名注入防护 | **有**：类型/长度/NUL/`-` 前缀校验 + `check-ref-format` + `show-ref --verify` |

---

## 五、架构分层

```
1. UI 组件      ProjectBranchPicker.tsx:165,220（分支下拉切换）
                DiffSidebar.tsx:56-61（只读分支行）
2. 渲染端网关    environment-api.ts:312,322-356（按 CHANNEL_TABLE 生成本地/SSH 方法）
3. Preload 桥   preload/environment-api.ts:25-35
4. IPC 协议层    shared/ipc-channels.ts:907-922
5. 主进程 handler desktop/main/ipc/app.ts:82-84
6. 转发层       desktop/main/git.ts:1 + packages/backend/src/index.ts:2（均 re-export）
                LAN 路径另有 packages/backend/src/execution-handlers.ts:131-133
7. Git 执行器    packages/backend/src/git.ts:7-67（execFile("git", args)）
8. 系统 git 二进制
```

IPC 契约样例：
```ts
// packages/shared/src/ipc-channels.ts:907
getGitBranch: ch("project:getGitBranch", "environment", "read")<{ cwd: string }, string | null>({ cwd: input.id }),
listGitBranches: ch("project:listGitBranches", "environment", "read")<{ cwd: string }, GitBranches>({ cwd: input.id }),
checkoutBranch: ch("project:checkoutBranch", "environment", "mutation")<{ cwd: string; branch: string }, string>({ cwd: input.id, branch: input.text }),
```

---

## 六、是不是成品

| 维度 | 证据 | 判定 |
|---|---|---|
| 版本号 | 根 0.1.0 / desktop **0.6.6** | ✅ |
| 发版记录 | README releases/downloads 徽章；`docs/release.md:5-40` 完整发布 SOP；`scripts/release-info.mjs`；`.github/workflows/release.yml` + `desktop-package.yml` | ✅ |
| 测试覆盖 | **349** 个 `*.test.ts(x)`；git 专项 `packages/backend/test/git.test.ts` 3 个 it（变量劫持、脏工作区/index.lock 保留、非仓库/unborn 分支）；CI 跑 `npm run test` + `test:perf`（`ci.yml:43-48`） | ✅ |
| 文档 | README / README.zh / CONTRIBUTING / SECURITY / GLOSSARY + `docs/` 约 20 篇 | ✅ |
| CI | `.github/workflows/ci.yml:1-107`，lint/typecheck/test、desktop 打包、验包、macOS/Windows 矩阵 | ✅ |
| 代码量 | 源码 ≈ 117294 行（733 文件） | ✅ 大型 |

> **结论：项目本身是成品（0.6.6 + 正式发版流水线 + 完整 CI/测试/文档）；
> 但 Git 能力是半成品 —— 67 行代码、3 个 API，只解决"看分支、切分支"，不构成版本控制系统。**

---

## 七、数据模型

```ts
// packages/shared/src/session.ts:421
/** git 分支信息（项目管理页/空态分支选择器用） */
export interface GitBranches {
	current: string | null;
	branches: string[];
}
```
- `getGitBranch(): Promise<string | null>`
- `checkoutBranch(): Promise<string>`（返回切换后的当前分支名）

**未找到** git status / log / diff 的结构化返回类型。

变更树 UI 的数据模型（**非 git**，transcript 派生，`packages/shared/src/transcript/turn-files.ts:17-43`）：
```ts
export interface DiffSection { toolCallKey: string; kind: "edit" | "write"; patch?: string; content?: string; }
export interface TurnFileChange { path: string; added: number; removed: number; sections: DiffSection[]; }
export interface TurnChanges {
	turnId?: string; turnIndex: number; files: TurnFileChange[];
	totalAdded: number; totalRemoved: number;
}
```

---

## 八、与 Xueer 逐项差异

| 能力项 | percho | Xueer 现状 | 差距 |
|---|---|---|---|
| 执行层加固 | **弱**：仅 env 清理 + `checkout --no-guess` | 唯一出口 `git.rs`（364 行）；hooks 禁用、fsmonitor 清空、safe.bareRepository、120s 超时、稳定错误码 | **我们领先** |
| 命令白黑名单 | **弱**：执行器无，subagent 只读白名单 9 项 | 无 git 工具 → 无此概念，但工具插槽可扩展 | percho 的白名单+词法解析写法值得借鉴 |
| 环境清理 | 7 个 `GIT_*`（另一处全量） | 10 个 `GIT_*` | 数量我们多；percho 的"全量清 `GIT_*` 前缀"更彻底，可合并 |
| 超时 | 5s / checkout 15s | 120s + TIMEOUT 错误码 | 我们更适合长操作；percho 无 TIMEOUT 语义 |
| 并发锁 | **无** | `repo_lock` + 全套生命周期 | **我们领先** |
| init | 无 | 无 | 平手 |
| status | 无 | 无 | 平手 |
| add / commit | 无 | 无 | 平手 |
| log | 无 | 无 | 平手 |
| diff | 无（DiffSidebar 非 git diff） | 无 | 平手 |
| **branch** | **有**（3 个 API + 防注入） | 无独立 git 工具 | **percho 领先**，可直接抄设计与校验 |
| worktree | 无 | 5522 行全套 | **我们大幅领先** |
| push | 无 | 无 | 平手 |
| 变更树 UI | 有（但 transcript 派生） | 无 | percho 交互可参考，**数据源必须换** |
| 历史图 | 无 | 无 | 平手 |
| AI 起草 message | 无 | 无 | 平手 |
| 敏感拦截 | 无 | 无 | 平手 |
| 撤销回滚 | 无 | 无 | 平手 |
| 快照 checkpoint | 无 | 无 | 平手 |
| 结构化数据模型 | 极简（`GitBranches`） | 无 | 双方都缺 |

---

## 九、结论

### ① 值得抄（4 项）

1. **分支切换的防注入三件套**：`check-ref-format` → `show-ref --verify` → `checkout --no-guess`，且**明确"不 reset、不 clean、不删锁"**（`git.ts:53-65`）—— 这条"不猜、不清理"的原则要写进我们的工具描述。
2. **subagent 只读命令白名单 + 命令链词法解析**（`policy.ts:43-57`）：能识别 `;`/`&&`/`-c`/`--git-dir` 绕过。我们要给 AI 固化 Git 工具时，**白名单 + 绕过后检测**是必需的同一套东西。
3. **环境变量剥离**：`git.ts:9-18`（定向 7 个）+ `project.ts:12`（全量 `GIT_*` 前缀）—— 我们可补"全量前缀清理"这一层。
4. **变更展示交互**（`DiffSidebar.tsx:396-479`）：按轮次分组 + 文件卡片 + 增删统计 + chip 跳转 —— 交互可参考，**但数据源要从 transcript 换成真 git status/diff**。

### ② 必须重写

1. **执行层加固** —— hooks/filter/diff.external/gpg.program 禁用、`safe.bareRepository=explicit`、分级错误码、长操作超时，必须按我们 `git.rs` 标准做。
2. **并发串行化** —— 移植我们的 `repo_lock`，别照搬 percho 的无锁实现。
3. **worktree 生命周期** —— 直接用我们已有的 `session_worktrees/`（5522 行），percho 零此能力。
4. **变更树数据层** —— `deriveTurnChanges` 是从 transcript 猜 diff，接真 git 时必须重写。

### ③ 可砍

1. UI 分支切换按钮（若我们场景不需要）
2. subagent prompt 里的文本约束（`prompt.ts:15,20-25`）—— 有硬性 gate 后属冗余
3. `checkout` 的 15s 特例超时 —— 应与统一超时策略合并
4. `PROTECTED_STATE_FILENAMES` 文本匹配保护 —— 桌面应用自身配置防护，与 Git 无关

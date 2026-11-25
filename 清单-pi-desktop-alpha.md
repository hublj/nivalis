# 清单 · pi-desktop (0.2.2-alpha) 的 Git 能力

> **本批 4 个参考项目中的第 4 份独立清单**
> **调研根目录**：`E:/pi/pi-desktop-master.zip` → 解压副本 `C:/Users/yaoyang/AppData/Local/Temp/pi-scan/pi-desktop-master`
> **调研日期**：2026-11-25 · **调研方式**：子代理（hy4flash-free）逐文件阅读 + 主控抽查复核（`COMMAND_TIMEOUT_MS = 30_000` @ `git-conveyor.ts:20`、`runGit` @ `git-worktree.ts:76`、`generateCommitMessage` @ `commit-message-generator.ts:249` 已核对无误）
> **本文档只讲 Git**
>
> ⚠️ **同名第三份**：这一份是 `pi-desktop` **0.2.2-alpha**（无 scope，desc "Desktop GUI for the Pi **and oh-my-pi** coding agents"），
> 与 dlyzzt 的 `@dlyzzt/pi-desktop` 0.5.2 是**两个不同项目**，与主人自己的 PI-Desktop 0.24.0-beta.1 也是不同项目。

---

## 零、★ 先纠正一个关键假设

> **"Git 能力来自 Pi / oh-my-pi 的内置 Git 工具" —— 这个前提在本项目里不成立。**
> 本项目的 Git 是**宿主自研**的，agent 只被当作"纯文本生成器"使用（且显式 `--no-tools` 关掉一切工具）。

### 证据链

**1. 宿主自己的执行器**（`src/main/git-worktree.ts:76-100`）：
```ts
export function runGit(args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<GitCommandResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', [...args], { cwd, env, stdio: ['ignore','pipe','pipe'], windowsHide: true })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) { resolvePromise({ stdout, stderr }); return }
      reject(new GitCommandError(args, code, stdout, stderr))
    })
  })
}
```

**2. preload 暴露的宿主 API**（`src/preload/index.ts:309-320`）：
```ts
// Git issue-to-PR conveyor. All mutating actions require explicit renderer clicks.
git: {
  status(): Promise<GitConveyorStatus>
  generateCommitMessage(request): Promise<GitCommitMessageSuggestion>
  localBranches(): Promise<string[]>
  switchBranch(...); createBranch(...)
  commit(options): Promise<GitConveyorStatus>
  push(): Promise<GitConveyorStatus>
  createPullRequest(options): Promise<GitConveyorPullRequestResult>
}
```

**3. 反证（最关键）** —— 唯一调用 agent CLI 的地方是 AI 起草 commit message，且**显式禁用 agent 的一切工具**（`src/main/commit-message-generator.ts:34-43`）：
```ts
return [
  '-p', '--mode', 'json', '--no-session', '--no-tools', '--no-skills',
  ...(model.engine === 'omp' ? ['--no-rules','--no-title','--no-lsp'] : ['--no-prompt-templates','--no-context-files']),
  ...(model.selection ? ['--provider', model.selection.provider, '--model', model.selection.model] : []),
  '--thinking', 'off',
  '--system-prompt', 'You write concise Git commit subjects in English. ...',
]
```

> **对我们的意义**：不存在"等上游提供 Git 工具"的捷径 —— 要 Git 能力，**必须在宿主侧自建工具与执行器**。
> 同时它验证了一条可行路线：**agent 只做文本生成（关掉工具），Git 的状态/提交/推送由宿主掌控** —— 这与我们"工具插槽 + 硬化执行器"的架构完全兼容。

---

## 一、身份卡

| 项 | 值 | 证据 |
|---|---|---|
| 包名 | `pi-desktop` | `package.json` |
| 版本 | **0.2.2-alpha** | `package.json:3` |
| 描述 | Desktop GUI for the Pi and oh-my-pi coding agents | `package.json` |
| 形态 | 单包：src/ bin/ docs/ resources/ scripts/ | 目录实测 |
| 技术栈 | TS 5.8.3 · React 19.1.0 · Zustand 5.0.5 · **Electron 43.7.7** · electron-vite 3.1.0 · Vite 6.3.5 · Tailwind 4.1.7 · **CodeMirror 6** · node-pty 1.1.0 · xterm 5.5.0 · electron-builder 26.0.12 | `package.json` |
| Git 实现规模 | **约 3185 行**（10 个文件）+ Git 专项测试约 2553 行 | 子代理实测 |
| 代码量 | 85,518 行 TS/TSX（非测试 57,690 行） | 实测 |
| 测试 | 200 个测试文件 / 1887 个 test-it-describe 声明，**Git 专项 144 个用例** | 实测 |

---

## 二、Git 能力全清单

| 功能 | 文件:行号 | 函数 | 实现 |
|---|---|---|---|
| init | **未找到**（生产代码无 `git init`，仅测试 fixture `git-conveyor.test.ts:40`） | — | — |
| **status** | `src/main/file-service.ts:354-375` / `git-conveyor.ts:159-162` / `git-worktree.ts:151-170` | `getGitStatus` / `listChangedPaths` / `inspectGitRepository` | `git status --porcelain=v1 -z --untracked-files=all` + 自写 `-z` 解析器 `parsePorcelainZEntries` |
| **add** | `git-conveyor.ts:796,824` | `commitAll` / `commitSelectedPaths` | `git add --update -- .`；选中路径 `git add -- <paths>` |
| **commit** | `git-conveyor.ts:765-803, 811-832` | `commitAll` / `commitSelectedPaths` | `git commit -m`；筛选用 `commit --only` + 临时 index |
| log | `git-conveyor.ts:533` | — | 仅 `git log -1 --pretty=%s`（取最后一条 subject） |
| **diff** | `git-conveyor.ts:472-497, 434-450`；`file-service.ts:428-443` | `readCommitDiff` / `readSelectedPathsDiff` / `getFileDiff` | `git diff` + `GIT_INDEX_FILE` 临时 index；`src/shared/git-diff.ts:64-66` `gitDiffArgs` 固定参数 |
| **branch** | `git-conveyor.ts:676-684, 703-722, 753-763` | `listLocalBranches` / `switchLocalBranch` / `createLocalBranch` | `for-each-ref` / `switch --no-guess --no-overwrite-ignore` / `check-ref-format` + `switch -c` |
| **worktree** | `git-worktree.ts:195-212`；`src/main/linked-worktrees.ts:37-49` | `createGitWorktree` / `removeGitWorktree` / `deleteMergedBranch` / `checkoutForLinkedTask` | `git worktree add -b` / `remove` / `branch -d`（只删已合并分支） |
| **push** | `git-conveyor.ts:834-854` | `pushBranch` | `git push [--set-upstream] remote HEAD:branch` |
| **PR** | `git-conveyor.ts:856-903` | `createPullRequest` / `findOpenPullRequest` / `readPullRequestBody` / `updatePullRequestBody` | 全部经 `gh pr create/list/view/edit` |
| 变更树 UI / 筛选提交 | `src/renderer/src/components/diff-viewer.tsx:62,306`；`git-conveyor-actions.tsx:232` | `DiffViewer` / `diffCommitSelection` / `GitConveyorActions` | React + 会话触及文件筛选，勾选后按路径提交 |
| 编辑器变更标记 | `src/renderer/src/components/code-editor-git.ts:10-48` | `parseGitLineMarkers` | CodeMirror 6 gutter 标记 added/modified/deleted |
| **提交历史图** | **未找到**（全仓只有 `log -1`，无 `--graph`/`oneline`） | — | — |
| **AI 起草 commit message** | `commit-message-generator.ts:249-279`；`commit-message-service.ts:31-81` | `generateCommitMessage` / `CommitMessageService` | 调 pi/omp CLI `--no-tools`，按 diff 指纹缓存、可 abort |
| 敏感文件拦截 | **弱** | — | 仅 `git-conveyor.ts:717` `--no-overwrite-ignore` 保护被忽略的 `.env`；`:783-789` untracked 不自动入提交 |
| **撤销回滚** | `file-service.ts:445-492` | `discardFileDiff` / `applyReversePatch` | `git apply --reverse --check` 预检后反向应用；不碰 index/commit |
| 检查点快照 | **部分有，非 checkpoint 系统** | `git-conveyor.ts:493-513` | SHA256 指纹 + `snapshotIndex`（`write-tree`），失败 `read-tree` 恢复 —— 用于"冻结 diff + 失败恢复" |

---

## 三、执行层

| 项 | 结论 | 证据 |
|---|---|---|
| 执行方式 | 系统 `git` 与 `gh` 二进制，**无内嵌库**（无 isomorphic-git/simple-git/nodegit） | `package.json:48-86` |
| 命令白/黑名单 | **通用白/黑名单未找到**；硬编码命令 + 局部参数防护：`git-conveyor.ts:704,755` 拒绝 `-` 开头分支名；用 `--literal-pathspecs` `--no-guess` `--no-overwrite-ignore` | — |
| 环境变量清理 | **未找到**。`runGit` 的 env 参数可选、默认继承 `process.env`；唯一主动设置的是 `GIT_INDEX_FILE`（临时 index） | `git-worktree.ts:78-83`、`git-conveyor.ts:438` |
| 超时 | `COMMAND_TIMEOUT_MS = 30_000`（runCommand，已实测核对）；`file-service.ts` 10s/5s/5s/10s；**`runGit` 无超时** | `git-conveyor.ts:20`、`file-service.ts:359-416` |
| 并发锁 | 仅 `file-service.ts:447` `discardingDiff` 布尔锁；`git-conveyor.ts:599-611` `ExpiringLookupCache` 合并并发查询。**commit/push/branch 无互斥锁** | — |

---

## 四、安全设计

| 项 | 结论与证据 |
|---|---|
| **`diff.external` 等劫持** | **有防护**：`src/shared/git-diff.ts:54-65` `gitDiffArgs` 用 `-c diff.relative=false -c diff.suppressBlankEmpty=false` + `--no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ --submodule=short`；测试 `file-service.test.ts:473-487` **故意配置恶意值验证结果** |
| **`core.hooksPath` / filter driver / `gpg.program`** | **未找到禁用**。反而测试 `git-conveyor.test.ts:67-68` **显式设置 `core.hooksPath` 并断言 hook 生效**；提交/切换/推送路径的 `runGit` 无 `-c core.hooksPath=NUL` 等硬化 → **存在仓库配置劫持面** |
| 路径越界 | **有**：`git-conveyor.ts:338-342` `isPathWithin` + `:374-383` `resolveSelectedPaths`（monorepo 子目录提交不能触达兄弟项目）；`file-service.ts:88-97` `isPathInsideWorkspace` |
| 敏感文件拦截 | **弱**：无密钥/凭据内容扫描；靠"untracked 需用户勾选"（`git-conveyor.ts:783-789, 404-424`）+ `--no-overwrite-ignore`（`:714-717`）间接防护；AI 起草时 stderr 不读、diff 不写日志（`commit-message-generator.ts:208-209, 271-276`） |
| **push 确认/预览** | **有 UI 确认**：`git-conveyor-actions.tsx:82-90` `confirmPush`（显示 remote/branch 目标）；push 前检查脏文件与进行中操作（`git-conveyor.ts:837-840`） |
| 协议白名单 | **未找到**：`git-conveyor.ts:844` 只拒绝 `remote === '.'`；无 https/ssh 白名单；PR 只走 GitHub `gh`，从 remote URL 解析 owner/repo（`:193-197`） |

---

## 五、架构分层

```
1. 渲染层      renderer/src/components/git-conveyor-actions.tsx:232  GitConveyorActions
               （按钮、Commit/PR 对话框、push 确认、状态轮询）
2. 预载桥      preload/index.ts:637-646  window.piDesktop.git.* → ipcRenderer.invoke
3. IPC 契约    shared/ipc-contracts.ts:170-180  GIT_CONVEYOR_STATUS/COMMIT/PUSH/CREATE_PR 等 11 个 channel
4. 主进程 handler  main/ipc/git-conveyor-handlers.ts:66-147  registerGitConveyorHandlers
               （assertTrustedSender + 入参校验 + 活动工作区解析）
5. 领域层      main/git-conveyor.ts  状态聚合、路径校验、index 快照、commit/push/PR 编排
6. 执行层      main/git-worktree.ts:76 runGit  /  git-conveyor.ts:204 runCommand → spawn 系统 git/gh
7. 旁路        main/file-service.ts:354/428/446  status/diff/discard
               main/git-head-watcher.ts:27  watchGitHead（监听 HEAD/refs 触发 UI 刷新）
```

---

## 六、是不是成品

| 维度 | 证据 | 判定 |
|---|---|---|
| 版本号 | 0.2.2-alpha | ✅ |
| 发版流程 | 打 `v*` tag → GitHub prerelease | `.github/workflows/build.yml:3-7, 133-157` |
| CI | lint + 单测 + typecheck + 三平台打包 | `build.yml:19-44, 46-131` |
| 测试 | 200 个测试文件 / 1887 个声明；**Git 专项 144 个用例**（`git-conveyor.test.ts` 58、`git-conveyor-actions.test.ts` 37 等） | ✅ |
| 文档 | README 25KB，Git 功能逐条说明 | `README.md:15-20, 58-67, 193-224` |
| 代码量 | 85,518 行 | ✅ |
| 截图佐证 | `docs/screenshots/diff-terminal.png` `review-panel.png` `chat-file-tree.png` | ✅ |

> **结论：成品级（工程完成度高），但按作者标注属 alpha 预发布；绝非半成品或玩具级。**

---

## 七、数据模型

| 结构 | 字段 |
|---|---|
| `GitConveyorStatus`（`shared/ipc-contracts.ts:319-355`） | `branch` `head` `lastCommitMessage` `dirtyFiles` `dirtyTrackedFiles` `ahead` `behind` `hasUpstream` `pushRemote` `upstreamBranch` `baseBranch` `aheadOfBase` `remoteUrl` `pullRequestRepo` `openPullRequest` |
| `GitOpenPullRequest`（`:357-360`） | `number` `url` |
| `GitCommitMessageSuggestion`（`:363-366`） | `message` `error` |
| `GitCommitMessageError`（`:368`） | `generation-failed` / `timed-out` / `engine-unavailable` |
| `GitConveyorCommitOptions`（`:379-392`） | `message` `paths?` `newFiles?` |
| `GitConveyorPullRequestOptions/Result`（`:394-405`） | `title` `body` `base?` `draft?` / `url` `output` |
| `GitBranchSwitchResult`（`:317`） | `{ok:true,status}` \| `{ok:false,error}` |
| `GitFileStatus`（`:1881-1885`） | `index` `worktree` `isStaged` |
| `PorcelainEntry`（`git-conveyor.ts:116-125`） | `index` `worktree` `path` `originalPath` |
| `ChangedPaths`（`:98-103`） | `tracked[]` `untracked[]` |
| `CommitDiffSnapshot`（`:461-464`） | `fingerprint` `diff` |
| `GitRepositoryInfo`（`git-worktree.ts:59-67`） | `repoRoot` `head` `branch` `status` |
| `GitWorktreeEntry`（`:69-74`） | `path` `head` `branch` `bare` |
| `GitDiffPaths`（`shared/git-diff.ts:185-188`） | `oldPath` `newPath` |
| `GitLineMarker`（`code-editor-git.ts:4-7`） | `line` `kind` |

---

## 八、与 Xueer 逐项差异

| 能力项 | pi-desktop | Xueer 现状 | 差距 |
|---|---|---|---|
| git 执行器归属 | 宿主自研（`git-conveyor.ts` + `git-worktree.ts`） | 唯一出口 `git.rs`（364 行 Rust） | **归属一致**；我们是 Rust 硬化版，它是 TS 编排版 |
| **hooks 禁用** | **无**（测试反而验证 hook 生效） | `core.hooksPath=NUL` | **我们领先**；它有仓库配置劫持面 |
| fsmonitor / 10 个 GIT_* 清理 | **无** | 有 | **我们领先**；它继承完整 process.env |
| `safe.bareRepository=explicit` | 无（靠错误文本判断 bare） | 有 | 我们更结构化 |
| 超时 | runCommand 30s / file-service 5–10s / **`runGit` 无超时** | 统一 120s | 互有长短：它部分路径可能挂死；我们统一但偏长 |
| 错误码体系 | `GitCommandError` + 本地化文本，无稳定码 | `WORKTREE_GIT_MISSING/FAILED/TIMEOUT` | 我们更利于程序化处理 |
| worktree 生命周期 | 有（约 1000 行：add/remove/branch -d/linked task 复用与回收） | **5522 行全套** | 我们更完整；它的 reclaim/registry/probe 较弱 |
| driver fail-closed | 仅 diff 侧 `--no-ext-diff` | 有 | 它只防 diff.external，不防 filter/gpg |
| git 选项黑名单 | 无通用黑名单，仅局部参数防护 | **无** | 双方都缺，可共同补强 |
| **冻结树 + 指纹 + CAS 写 HEAD** | **部分有**：`GIT_INDEX_FILE` 临时 index + SHA256 diff 指纹（`git-conveyor.ts:438,493`） | **无** | **值得抄** |
| **结构化 status 数据模型** | **有**（15 字段 + porcelain 解析器） | 无 | **最值得抄** |
| **AI 起草 commit message** | **有**（agent CLI `--no-tools` + 提示词注入防护） | 无 | **值得抄**（改成我们的模型网关） |
| push / PR | 有（`git push` + `gh pr create/list/edit`） | 无 | 可抄 UI 流程；执行层必须重写 |
| 敏感内容闸门 | 弱 | 无 | 双方都缺；它的 `.env` 保护点值得吸收 |
| 撤销回滚 | 有（`git apply --reverse`，逐 patch 预检） | 无 | 可抄（纯工作树，不动 commit） |
| 提交历史图 | 未找到 | 无 | 双方皆无，可砍 |
| init / stash / reset --hard | 未找到 | 无 | 可砍 |
| 并发锁 | 仅 discard 布尔锁 | repo_lock 等 | 我们领先 |

---

## 九、结论

### ① 值得抄（6 项）

1. **`GitConveyorStatus` 结构化数据模型 + `-z` porcelain 解析**（`ipc-contracts.ts:319-355`）—— 直接补我们"结构化 status/log"缺口
2. **冻结树 + diff 指纹 + index 快照恢复**（`git-conveyor.ts:438, 493-513`）—— 补我们"冻结树+指纹+CAS 写 HEAD"缺口
3. **filtered commit**（`commit --only` + 临时 index，`git-conveyor.ts:811-832`）—— 提交指定路径而不动全量索引
4. **AI 起草 commit message 全套**（`commit-message-generator.ts` + `commit-message-service.ts`）：`--no-tools` 禁用工具、diff 指纹缓存、可 abort、**stderr 不回显、diff 不写日志**（防泄漏）
5. **`git apply --reverse` 撤销**（`file-service.ts:445-492`）—— 逐 patch 预检后反向应用，纯工作树不碰 commit
6. **push 确认 UI**（`git-conveyor-actions.tsx:82-90`）—— push 前显示 remote/branch 目标 + 检查脏文件
7. **`gitDiffArgs` 固定参数**（`shared/git-diff.ts:54-65`）—— diff 劫持防护参数集，配合"故意配置恶意值验证"的测试写法

### ② 必须重写（3 项）

1. **所有执行层** —— 直接 `spawn('git')`、继承环境、无 hooks 禁用、无统一超时、无稳定错误码：必须换成我们 `git.rs` 的 hardened 出口
2. **`gh` PR 流程** —— 要改成我们自己的 token 管理、协议白名单与确认策略
3. **hooks 策略** —— 它默认执行 hooks，我们必须保持 `core.hooksPath=NUL` 禁用

### ③ 可砍

- 提交历史图（不存在）、init / stash / reset --hard（不存在）
- 它的 i18n 错误文本层（我们要稳定错误码，不要本地化文本）
- `gh` 依赖本身（我们不做 PR，或者后置）

### ④ 对我们的整体启示

> **这条最重要**：它证明了"**agent 只做文本生成（工具全关），Git 的状态/提交/推送由宿主掌控**"是一条完全走得通的路 ——
> 而这正是我们要的形态：**Git 工具是我们宿主自己声明的固化工具，模型只是调用者**。
> 它把 agent CLI 当纯文本生成器用（`--no-tools --no-skills --no-session`），我们则把 Git 做成 `builtin_tool_defs()` 里的正式工具 —— **形态更硬，且能拿到结构化返回值和权限控制**。

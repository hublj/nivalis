# 清单 · oh-my-pi (omp) 的 Git 能力

> **本批 4 个参考项目中的第 1 份独立清单**
> **调研根目录**：`E:/pi/oh-my-pi-main.zip` → 解压副本 `C:/Users/yaoyang/AppData/Local/Temp/pi-scan/oh-my-pi-main`
> **调研日期**：2026-11-25 · **调研方式**：子代理（hy4flash-free）逐文件阅读 + 主控抽查复核（关键行号、代码片段、版本号已核对无误）
> **本文档只讲 Git**

---

## 一、身份卡

| 项 | 值 | 证据 |
|---|---|---|
| 项目名 | `omp`（oh-my-pi） | `package.json` name=omp |
| 版本 | **19.1.1** | `Cargo.toml:29-30`、`packages/coding-agent/package.json:3` |
| 形态 | Rust crates + TS packages 混合 monorepo，Bazel 构建 | `Cargo.toml` + `MODULE.bazel` + `bun.lock` |
| packages | agent / ai / browser-relay / catalog / coding-agent / collab-web / metaharness / mnemopi / natives / omptype / snapcompact / stats / tui / utils / wire | 目录实测 |
| crates 关键 | **vcs**（VCS 抽象）/ **shell**（git builtin + guard）/ **natives**（NAPI 桥） | 目录实测 |
| Git 执行方式 | **混合**：gix(gitoxide) 内嵌为主，git CLI 作受控逃逸舱 | `crates/vcs/src/lib.rs:1-9` |
| Git 相关代码量 | vcs git ≈ 15926 行 + shell git ≈ 2702 行 + NAPI vcs.rs 1600+ 行 | 实测 |

**一句话**：这是本批里 **Git 含量最重、工程最成熟**的一个，且它的 VCS 抽象层跟我们"插槽+可拔零件"的战略高度相关。

---

## 二、Git 能力全清单

| 功能 | 文件:行号 | 函数 | 怎么实现 | 内嵌/CLI |
|---|---|---|---|---|
| **仓库发现** | `crates/vcs/src/git/mod.rs:63,156` | `GitRepo::discover` / `discover_info` | 纯 fs 向上 walk，解析 `.git` 指针 + commondir + reftable 检测，**无子进程** | 内嵌 |
| init | — | — | **未找到对外 API**（仅内部 `gix::init`、测试用） | — |
| **status** | `crates/vcs/src/git/read.rs:283,438` | `status_porcelain` / `status_summary` | gix 索引/树遍历，失败兜底 git CLI | 内嵌+CLI兜底 |
| **add / stage** | `crates/vcs/src/git/mutate.rs:135` | `stage_files` | gix 写索引，含 clean filter / LFS（`filter.rs`） | 内嵌 |
| **add 部分 hunk** | `crates/vcs/src/git/mutate.rs`（经 patch.rs） | `stageHunks` | 生成 patch + `git apply --cached` 语义 | 内嵌 |
| **commit** | `crates/vcs/src/git/mutate.rs:231,256` | `commit_create` / `commit_with_index` | gix 写树+commit 对象，**CAS 检查 HEAD**，跑 hooks | 内嵌（签名走 CLI） |
| 签名提交 | `crates/vcs/src/git/mutate.rs:1339` | `sign_commit` | `git commit-tree -S`，遵守 gpg.format | **CLI** |
| **log** | `crates/vcs/src/git/read.rs:571,599,734` | `log_subjects` / `log_onelines` / `commit_details` | gix revwalk；`rev_list_range`/`merge_base`/`rev_list_touching` 齐全 | 内嵌 |
| **diff** | `crates/vcs/src/git/diff.rs`（2360 行） | `diffText`/`diffTree`/`diffBlobs`/`diffNoIndex` | gix diff 引擎，输出 git patch 方言，支持 binary/max_bytes/rename | 内嵌 |
| numstat / changed_files | `crates/vcs/src/git/read.rs` | `numstat` / `changed_files` / `hasDiff` | gix | 内嵌 |
| **branch** | `mutate.rs:505,539,579` + `read.rs:169` | `create_branch`/`delete_branch`/`checkout_new_branch`/`list_branches` | gix refs | 内嵌 |
| checkout | `mutate.rs:496` | `checkout` | gix | 内嵌 |
| **worktree** | `mutate.rs:805,1175,1192` | `worktree_add`/`worktree_remove`/`worktree_prune` | **CoW 克隆**（APFS clonefile / reflink / Windows block clone）+ 失败回退 checkout | 内嵌+shell |
| **push** | `crates/vcs/src/git/cli.rs:682` | `GitRepo::push` | `git push --no-follow-tags`，30min 超时，支持 `--force-with-lease` | **CLI（网络）** |
| fetch | `cli.rs:707` | `GitRepo::fetch` | `git fetch +src:dst` | CLI（网络） |
| clone | `cli.rs:731` | `clone` | `git clone --depth 1 --single-branch` | CLI（网络） |
| PR | — | — | **未找到**（仅 URL 解析 + gh 工具） | — |
| **stash** | `mutate.rs:613` | `stash_create` / `stashPush` / `stashTryPop` | gix+CLI 混合，guard 限制跨分支 stash | 混合 |
| **撤销/回滚** | `mutate.rs:586,631,644` | `restore` / `reset` / `clean` | gix（Soft/Mixed/Hard） | 内嵌 |
| cherry-pick / revert | `mutate.rs` + `index.d.ts:972,1087` | `cherryPick` / `cherryPickAbort/Skip` | gix 状态机 | 内嵌 |
| patch 正反应用 | `crates/vcs/src/types.rs:309-321` | `applyPatch(reverse/three_way/cached)` | gix apply | 内嵌 |
| **变更树 UI** | `packages/coding-agent/src/ui/apps/git/tree.ts` + `sidebar.tsx` | 文件树 + diff pane | 全屏 TUI，file/split/inline/hunk 四视图 | — |
| **提交历史图** | — | — | **未找到**（无 `log --graph`） | — |
| **AI 起草 commit message** | `packages/coding-agent/src/commit/conventional/service.ts:52` | `generateGitCommit` | 4 角色 map-reduce，**模型调用禁用工具** | — |
| **AI 选择暂存** | `packages/coding-agent/src/cli/git-tui/ai-stage.ts:92` | `aiStage` | judge 模型逐 hunk 打分 + `git apply --cached` | — |
| 敏感文件拦截 | `mutate.rs:2304,2316` | `is_dotenv` / `prune_nonrelocatable_clone_dirs` | 仅 worktree CoW 克隆时删未跟踪 `.env*` | 内嵌 |
| 检查点快照 | — | — | **未找到独立 checkpoint**（最接近的是 `git-overview.ts:51` 只读快照 + `refs/omp/discarded` reflog） | — |

### 关键代码：commit 的 CAS + hooks（注意它**执行** hooks，跟我们禁用相反）

```rust
// crates/vcs/src/git/mutate.rs:291
if !options.no_verify {
    run_commit_hook(self, "pre-commit", &[], index_path)?;
    index = load_index()?;                      // hook 可能改了索引 → 重读
    reject_unmerged_index(&index, "git commit")?;
}
let old_commit = repo.head()?.try_peel_to_id()?.map(|id| id.detach());
if let Some(expected) = options.expected_head.as_deref() {
    let expected = repo.rev_parse_single(expected)?.detach();
    if old_commit != Some(expected) {
        return Err(Error::HeadMoved { expected: ..., actual: ... });
    }
}
```

---

## 三、★ `crates/vcs/src/git` 是不是可插拔 VCS 抽象层？

**结论：不是 trait 插槽，是 `Repo` enum + 手写 `match` 分发的"便携门面"。可换后端（git/jj），但加新后端要改 enum 和每一处 match —— 不满足我们"删模块+断接口主程序零改动"的战略。**

### 3.1 抽象形态

```rust
// crates/vcs/src/lib.rs:53-61（已实测核对）
/// A discovered repository, dispatching portable operations to its backend.
#[derive(Debug, Clone)]
pub enum Repo {
    /// Git owns the directory (including jj-git colocated workspaces).
    Git(Arc<git::GitRepo>),
    /// Jujutsu owns the directory (its root is strictly deeper than any git checkout).
    Jj(Arc<jj::JjWorkspace>),
}
```

**没有 `trait RepoBackend`**。所有便携操作在 `impl Repo` 里 `match self` 分发（`lib.rs:63-265`），约 20 个方法。

### 3.2 接口方法签名（全部在 `lib.rs:63-265`）

```rust
pub const fn kind(&self) -> VcsKind;                                  // :65
pub fn root(&self) -> &Path;                                          // :73
pub fn primary_root(&self) -> PathBuf;                                // :81
pub fn prefix_of(&self, dir: &Path) -> Option<String>;                // :89
pub const fn supports(&self, feature: Feature) -> bool;               // :97
pub fn label(&self) -> Result<Option<String>>;                        // :108
pub fn head_id(&self) -> Result<Option<String>>;                      // :116
pub fn status_summary(&self) -> Result<StatusSummary>;                // :124
pub fn status_porcelain(&self, options: &StatusOptions) -> Result<String>;  // :132
pub fn diff_text(&self, options: &DiffOptions) -> Result<String>;     // :140
pub fn changed_files(&self, options: &DiffOptions) -> Result<Vec<String>>;  // :164
pub fn numstat(&self, options: &DiffOptions) -> Result<Vec<NumstatEntry>>;  // :175
pub fn uncommitted_diff(&self, files: &[String]) -> Result<String>;   // :186
pub fn log_subjects(&self, count: usize) -> Result<Vec<String>>;      // :211
pub fn log_onelines(&self, count: usize) -> Result<Vec<String>>;      // :219
pub fn commit_details(&self, rev: &str) -> Result<CommitDetails>;     // :227
pub fn ls_files(&self, others: bool, exclude_standard: bool) -> Result<Vec<String>>; // :235
pub fn watch_target(&self) -> PathBuf;                                // :243
pub const fn as_git(&self) -> Option<&Arc<git::GitRepo>>;             // :251  ← 逃逸舱
pub const fn as_jj(&self) -> Option<&Arc<jj::JjWorkspace>>;           // :259  ← 逃逸舱
```

### 3.3 抽象边界怎么划

| 机制 | 做法 | 位置 |
|---|---|---|
| 能力差异 | `enum Feature { StagedDiff, RevDiff }`，`supports()` 查询，git 全 true / jj 全 false | `lib.rs:34-40, 97-104` |
| 不支持就明确拒绝 | `require_jj_diff_options` → `Error::Unsupported`（cached/base/head 对 jj 一律拒） | `lib.rs:273` |
| 逃逸舱 | git 特有操作不进门面，走 `as_git()` 拿具体 handle | `lib.rs:251` |
| 共享数据模型 | `types.rs` 的 `StatusSummary`/`DiffOptions`/`CommitDetails` 被两后端复用 | `types.rs` |

**git 层独有的约 50 个方法**（stage_files / commit_create / push / worktree_add 等）**不在 `Repo` 门面里**，只在 `index.d.ts:955-1106` 暴露给 TS。

### 3.4 `crates/shell/src/git` 是什么

两层：
- **`shell/src/git/mod.rs`（975 行）** = git builtin 的分层引擎 + 内嵌 worktree add。两个开关 `PI_SMART_GIT`（worktree add 走 omp_vcs）/ `PI_GIT_GUARD`（破坏性命令在共享 checkout 里拒绝）。`GIT_REPO_LOCATION_ENV_VARS`（`mod.rs:53-60`）是 6 个重定向变量清理列表。
- **`shell/src/git/guard.rs`（1727 行）** = **共享 checkout 保护**（黑名单式语义判定）。判定结果 `Verdict`（`guard.rs:722-739`）：

```rust
enum Verdict {
    Allow,
    Stash(Stash),
    Destructive,           // 丢弃工作区/索引，冲突中也拒
    ResetTo(String, bool), // reset 到非 HEAD 的提交
    ConflictOnly,          // 仅冲突进行中允许
    BranchMove,            // 切分支/移动分支，冲突中也拒
    CheckoutOne(String),
}
```
`classify()`（`guard.rs:754`）只判定 stash/reset/checkout/switch/restore 五类。共享 checkout 中拒绝 stash/reset --hard/switch/checkout branch/restore；私有 checkout 允许，但先把丢弃内容存到 `refs/omp/discarded` reflog（`guard.rs:301-315`）。

**分工**：vcs crate = 数据模型 + 内嵌 git 操作 + CLI 硬化执行器；shell git = 接进 Bash 工具的行为策略（guard + CoW worktree）。模型通过 Bash 工具间接调用（`crates/shell/src/tools/mod.rs:69-75` 注册 git builtin，但不列进给模型的 builtin 清单，因为它是 wrap 二进制）。

---

## 四、AI 起草 commit message（重量级实现）

**主流程**：`packages/coding-agent/src/commit/conventional/service.ts:52` `generateGitCommit`
→ 取 staged 文件 + `diffText({cached:true})` + `numstat` + 近 100 条 log 上下文
→ `generateConventionalCommit` → `repo.commitCreate(...)`（`pipeline.ts:61`）

**模型调用**（`commit/conventional/inference.ts:128-141`）：
```typescript
const message = await completeSimple(
    target.model,
    { systemPrompt: ..., messages: [{ role: "user", content: request.userPrompt, timestamp: Date.now() }] },
    { apiKey: target.apiKey, sessionId: this.#sessionId, maxTokens: 16_384, reasoning, signal },  // 120s 超时
);
```
**关键**：`completeSimple` **没有 `tools` 参数 → 模型调用完全禁用工具，纯文本一次生成**。4 种角色 `analysis`/`summary`/`map`/`fast`（`inference.ts:14`），analysis 用 primary、其余用 smol。有缓存、解析校验重试、usage journal。

**AI 选择暂存**（`cli/git-tui/ai-stage.ts:92` `aiStage`）：judge 模型逐 hunk 打分（并发 64，阈值 0.6），再用"none of these"问题验证（`:192-203`），最后 `repo.stageHunks(...)` + `repo.stageFiles(...)`。

---

## 五、执行层与安全

### 5.1 执行方式（混合策略，`crates/vcs/src/lib.rs:1-9` 原文）

> git (GitRepo) runs primarily on gitoxide. The git binary handles credential-bound network transfers, reftable repositories, whole-worktree status/untracked walks ..., and configured commit signing.
> jj (JjWorkspace) runs on jj-lib ... No subprocess at all.

三类 CLI 逃逸舱（`cli.rs:1-16`）：① 网络（clone/fetch/push）② reftable ref 访问 ③ 全工作区 status/untracked walk。

### 5.2 环境变量清理（`cli.rs:193-221` `apply_env`）

清 **11 个** `GIT_*`（比我们多 5 个 pathspec 类）：
`GIT_DIR` `GIT_COMMON_DIR` `GIT_WORK_TREE` `GIT_INDEX_FILE` `GIT_OBJECT_DIRECTORY` `GIT_ALTERNATE_OBJECT_DIRECTORIES` `GIT_LITERAL_PATHSPECS` `GIT_GLOB_PATHSPECS` `GIT_NOGLOB_PATHSPECS` `GIT_ICASE_PATHSPECS`

另设：`LC_MESSAGES=C`、`GIT_OPTIONAL_LOCKS=0`、`GIT_ASKPASS=true`、`GIT_EDITOR=true`、`GIT_TERMINAL_PROMPT=0`、`SSH_ASKPASS=false`。
shell 侧另清 `GIT_CONFIG_GLOBAL/SYSTEM/NOSYSTEM/PARAMETERS`（`shell/src/git/mod.rs:734-737`），并识别 `GIT_CONFIG*` 前缀（`:89-96`）。

### 5.3 hardened_args（`cli.rs:137-151`）

只读 → 加 `--no-optional-locks`；写 → `-c core.fsmonitor=false -c core.untrackedCache=false`。

### 5.4 超时 / 并发 / 输出（`cli.rs:39-56`）

```rust
pub const COMMAND_TIMEOUT: Duration = Duration::from_mins(5);
pub const NETWORK_TIMEOUT: Duration = Duration::from_mins(30);
pub const SYNC_TIMEOUT: Duration = Duration::from_secs(5);
pub const OUTPUT_LIMIT_BYTES: usize = 8 * 1024 * 1024;
```
tokio select + 超时后 SIGTERM→SIGKILL（`cli.rs:660-668`）、CancellationToken、输出截断标记、`setsid` 防抢 TTY（`:242-244`）。

### 5.5 防"仓库配置劫持" —— **弱，这是它的短板**

| 攻击面 | omp 表现 | 证据 |
|---|---|---|
| `core.hooksPath` | **遵守而非禁用**，跑 `pre-commit`/`commit-msg`（可 `--no-verify` 绕） | `mutate.rs:291-296, 1161-1172` |
| `gpg.program` | **遵守** | `mutate.rs:1335-1356` |
| `diff.external` | 主 diff 走 gix 不受影响；仅测试 oracle 用 `--no-ext-diff` | `lib.rs:347` |
| filter driver | 内嵌实现 clean/smudge | `git/filter.rs:119` |
| `submodule.recurse` | guard 读取并据此拒绝（策略感知，**非 fail-closed 禁用**） | `guard.rs:324, 617-633` |
| 协议白名单 | **未找到** | — |
| push 确认/预览 | **未找到**（直接 push），有 `--force-with-lease` | `commit/execute.ts:48` |

---

## 六、架构分层（从 UI 到 git 执行）

```
[L1] UI      packages/coding-agent/src/ui/apps/git/{app,sidebar,diff-pane}   渲染 TUI、捕获键位、提交表单
[L2] 编排    commands/git.ts + cli/git-tui.tsx + cli/git-tui/state.ts        装配 host，编排 aiStage/generateCommitMessage/commit
[L3] 能力    commit/conventional/{service,generate,inference}.ts + cli/git-tui/ai-stage.ts   调模型生成 message / judge 选 hunk
[L4] NAPI    crates/natives/src/vcs.rs + packages/natives/native/{vcs,index}.d.ts   Rust 结构跨语言暴露（VcsRepo + ~50 方法）
[L5] 门面    crates/vcs/src/lib.rs (Repo enum) + types.rs                     detect 选后端、portable 操作 match 分发、Feature 能力标记
[L6] 后端    crates/vcs/src/git/{read,mutate,diff,patch,filter,open}.rs        gix 内嵌实现
      +       crates/vcs/src/jj/ops.rs                                        jj-lib，无子进程
[L7] CLI     crates/vcs/src/git/cli.rs                                        仅网络/reftable/全walk/签名走 git 二进制（hardened_args + apply_env + 超时/取消/输出上限/setsid）

[旁路] 模型 → Bash 工具 → crates/shell/src/tools/git.rs (git builtin)
        → crates/shell/src/git/{guard.rs(共享 checkout 判定), mod.rs(CoW worktree add)}
        → 系统 git 二进制（绝对路径，防递归回 builtin）
```

---

## 七、是不是成品

| 维度 | 证据 | 判定 |
|---|---|---|
| 版本号 | `19.1.1`（主版本 19） | ✅ |
| 测试覆盖 | vcs git 模块 ≈ **114** 个 Rust 单测（mutate 38 / patch 26 / diff 17 / read 16 / mod 10 / cli 6 / filter 1）；NAPI 89 个 TS 测试；UI git 测试 16 个 | ✅ 非常充分 |
| 文档 | `docs/` 数十篇（cli-reference / bash-tool-runtime / hooks / environment-variables）；`commands/git.ts:16-29` 内联 help | ✅（但**无专门 git/vcs 架构文档**） |
| CI | `.github/workflows/ci.yml:264` 明确 query `//crates/vcs/... + //crates/shell/... + //crates/natives/...` | ✅ |
| 发版记录 | zip 副本无 git 元数据 | ⚠️ 无法核验（副本限制，非项目缺失） |
| 代码量 | vcs git 15926 行 + shell git 2702 行 + NAPI 1600 行 | ✅ 大型 |

**结论：成品，且是成熟产品级。** 唯一弱项是缺独立 git/vcs 架构文档。

---

## 八、数据模型

全部在 `crates/vcs/src/types.rs`（NAPI 映射见 `packages/natives/native/index.d.ts`）：

| 结构 | 字段 |
|---|---|
| `StatusSummary`（`:22-29`，已实测核对） | `staged:u32` `unstaged:u32` `untracked:u32` |
| `GitRepoInfo`（`:34-50`） | `repo_root` `git_entry_path` `git_dir` `common_dir` `head_path` `is_reftable` |
| `HeadState`（`:54-69`） | `Ref{ref_name,branch,commit}` / `Detached{commit}` |
| `LinkedWorktree`（`:90-95`） | `root` `primary_root` |
| `WorktreeEntry`（`:99-108`） | `path` `head` `branch` `detached` |
| `CommitDetails`（`:152-161`） | `sha` `parents` `author` `message` |
| `CommitAuthor`（`:141-148`） | `name` `email` `date` |
| `NumstatEntry`（`:174-181`） | `path` `added:Option<u32>` `removed:Option<u32>`（None=二进制） |
| `TreeEntry`（`:165-170`） | `path` `mode:u32` |
| `BlobChange`（`:186-192`） | `path` `old_id` `new_id` `old_mode` `new_mode` |
| `DiffOptions`（`:201-226`） | `cached` `base` `head` `files` `context` `binary` `max_bytes` |
| `StatusOptions`（`:242-249`） | `untracked` `pathspecs` `nul_terminated` |
| `CommitOptions`（`:253-272`） | `author` `allow_empty` `amend` `files` `index_path` `expected_head`(CAS) `no_verify` |
| `HunkSelection`（`:292-297`） | `path` `hunks: HunkSpec{All\|Indices\|Lines}` |
| `ApplyOptions`（`:311-321`） | `cached` `index_path` `reverse` `three_way` |
| `ResetMode`（`:325-333`） | `Soft` `Mixed` `Hard` |
| `PushOptions`（`:361-368`） | `remote` `refspec` `force_with_lease` |
| `CloneOptions`（`:372-379`） | `ref_name` `sha` `timeout` |

TS 侧 TUI（`cli/git-tui/model/state.ts`）：`ChangedFile{path,origPath?,kind,area,additions?,deletions?}`（`:13-21`）· `HeadCommit{sha,shortSha,subject,body,authorName,authorEmail,authorDate,parents,files,filesLoaded}`（`:24-37`）· `GitViewState{cwd,branch,clean,unstaged,staged,headCommit}`（`:102-109`）

---

## 九、与 Xueer 逐项差异

| 能力项 | oh-my-pi | Xueer 现状 | 差距 |
|---|---|---|---|
| 执行层加固 | 有（gix 主 + CLI 硬化） | 有（`git.rs` 364 行唯一出口） | 相当；omp 多 pathspec 清理，我们多 `safe.bareRepository=explicit` |
| 命令白黑名单 | 弱（shell guard 语义判定 5 类） | 无 | **omp 领先** |
| 环境清理 | 强（11 GIT_* + GIT_CONFIG*） | 强（10 GIT_*） | omp 多 5 个 pathspec；**我们该补 GIT_CONFIG* 前缀识别** |
| 超时 | 分级 5min/30min/5s + SIGKILL | 统一 120s | omp 更细 |
| 并发锁 | OnceLock + HEAD CAS | repo_lock | 方向不同 |
| **VCS 抽象层** | 有（Repo enum + Feature，非 trait） | 无 | **我们要做插槽 → 它的门面思路可借鉴，enum 形态不可照搬** |
| init | 无对外 API | 无 | 平手 |
| status | 强 | 无结构化 | **omp 领先** |
| add | 强（含 hunk 级） | 无 | omp 领先 |
| commit | 强（CAS + hooks + 签名） | 无 | omp 领先 |
| log | 强 | 无 | omp 领先 |
| diff | 强（gix 2360 行） | 无 | omp 领先 |
| branch | 强 | 无 | omp 领先 |
| worktree | 强（CoW 克隆 + guard） | 强（5522 行全套） | **我们更全**；omp 强在 CoW |
| push | 有（无确认/预览/协议白名单） | 无 | omp 领先 |
| PR | 无 | 无 | 平手 |
| 变更树 UI | 有（四视图 TUI） | 无 | omp 领先 |
| 历史图 | 无 | 无 | 平手 |
| **AI 起草 message** | 强（4 角色 + cache + judge） | 无 | **omp 显著领先** |
| 敏感拦截 | 弱（仅 CoW 克隆删 .env*） | 无 | 双方都缺 |
| 撤销回滚 | 有 | 无 | omp 领先 |
| 快照 checkpoint | 无 | 无 | 平手 |
| **结构化数据模型** | 强（types.rs 完整） | 无 | **omp 显著领先** |
| git TUI | 强 | 无 | omp 领先 |

---

## 十、结论

### ① 值得抄

| 抄什么 | 对应文件 |
|---|---|
| **全套结构化数据模型**（直接补我们"结构化 status/log"缺口） | `crates/vcs/src/types.rs` |
| **环境清理增补**：5 个 pathspec 类 GIT_* + `GIT_CONFIG*` 前缀识别 | `crates/vcs/src/git/cli.rs:193-221`、`shell/src/git/mod.rs:734-737` |
| **CAS 提交语义**：`expected_head` → `Error::HeadMoved` + private index 提交 | `crates/vcs/src/git/mutate.rs:256-320` |
| **AI 起草 message 全套**（禁用工具、4 角色、缓存、校验重试） | `commit/conventional/{service,inference}.ts` |
| **AI 选择暂存**（judge 逐 hunk 打分 + none-of-these 验证） | `cli/git-tui/ai-stage.ts:92` |
| **危险命令语义判定**（补我们"没有 git 选项黑名单"缺口） | `crates/shell/src/git/guard.rs:722-760` |
| **签名/网络单独走受控 CLI** 的思路 | `crates/vcs/src/git/mutate.rs:1339` |
| **能力标记 Feature + Unsupported 拒绝** 机制 | `crates/vcs/src/lib.rs:34-40, 97-104, 273` |

### ② 必须重写

- **hooks 策略**：omp **默认执行** hooks（`mutate.rs:291`），我们必须保持 `core.hooksPath=NUL` 禁用 —— 照搬会引入恶意 pre-commit 劫持。只借鉴它的 `no_verify` 开关设计。
- **`Repo` enum → 必须改成 trait 插槽**：enum + match 不满足我们"删模块+断接口零改动"战略。
- **worktree 隔离**：omp 的 guard 是"共享 checkout 行为约束"，我们的是"物理 worktree 隔离"，安全模型不同，不可替换。
- **TUI**：依赖 TTY + Bun/pi-tui，只能借鉴交互模型。
- **敏感拦截**：omp 只在 CoW 克隆删 `.env*`，我们要通用内容闸门，需另起炉灶。

### ③ 可砍

- **jj 后端**（`crates/vcs/src/jj/ops.rs` 38K 行）——除非明确要支持 Jujutsu
- **TUI 花哨功能**（minimap / 图片预览 / LFS media / avatar）
- **commit agentic 多 agent 归属**（`commit/selective/attribution.ts` 等）
- **gpg 签名路径**（`sign_commit`）——若不做签名 commit

### ④ 它的 VCS 抽象对我们"插槽+可拔零件"的借鉴 + `GitExecutor` 接口设计

**可借鉴 4 点**：
1. **门面与实现分离** —— `Repo` 只暴露便携操作，git/jj 细节藏各自模块；我们保留这层，但 enum 换 trait object。
2. **能力标记而非类型强制** —— `Feature` + `supports()`，不支持就 `Error::Unsupported`，不 panic。抄 `require_jj_diff_options` 的"验证器复用"模式。
3. **逃逸舱受控** —— `as_git()` 让 git 特有操作显式绕过门面；我们的插槽也提供"具体后端 handle"逃生口，但要求显式调用、可审计。
4. **共享数据模型** —— `types.rs` 让两后端返回同一结构；我们所有可拔零件只依赖 `git-types` crate，不依赖具体实现。

**建议的 `GitExecutor` 插槽设计**：

```rust
// 核心 crate 只留：一个 trait + 一个能力枚举 + 数据模型，不含任何具体 git 逻辑
#[async_trait]
pub trait GitExecutor: Send + Sync {
    fn kind(&self) -> VcsKind;
    fn root(&self) -> &Path;
    async fn execute(&self, cmd: GitCommand) -> Result<GitOutput>;
    fn supports(&self, cap: Capability) -> bool;
}

pub enum Capability { Status, Diff, Commit, Log, Worktree, Push, Stash, AiDraft, ... }
```

设计要点：
- **每个能力一个零件 crate**（`git-exec-status` / `git-exec-commit` / `git-exec-worktree`…），各自实现 trait 的一个能力切面。
- **可选后端**：`GitExecutorCli`（硬化 git 二进制）/ `GitExecutorNative`（gix，抄 omp 的 git 后端）/ `GitExecutorJj`（可砍）。
- **能力协商**：调用方先 `supports(cap)`，不支持走 `Error::Unsupported` —— 实现"删零件后主程序不崩"。
- **硬化做成 decorator 而非实现细节**：`HardenedExecutor { inner: Box<dyn GitExecutor> }` 统一做环境清理、hooks 禁用、超时、错误码 —— **换后端时安全基线零改动**，正好满足"可插拔 + 安全不退化"。

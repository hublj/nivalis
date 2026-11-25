# Git 交付单对比 · 原始交接卡 vs 实际落地

> **这份文件回答一个问题**：原始交接卡（`D:/r/交接卡-2026-11-25-原始完整版.md`）里关于**带 R 的（Reasonix）**那部分要求，我实际做到了几成？
>
> **出处**：原始交接卡由**主人自己写**于 2026-11-25 03:34，在 AI 介入之前。AI 全程**没有打开过这份文件**——它是 13:21 主人为对照才拿出来的。
>
> **原则**：逐条对照，缺的就写缺，不找补。

---

## 0. 一句话结论

| | |
|---|---|
| **原始交接卡点名要抄的四样** | **2 样有（1 样是继承来的）、1 样绕过、1 样漏了** |
| **原始交接卡点名的三处源码** | **一处都没读**（285 行 vs 我实际读的 6967 行） |
| **原始交接卡的"取向"要求** | ✅ **做到了** —— 抄技术、换取向（防智能体 → 智能体自动管版本） |
| **我今天额外做的** | 7 项，交接卡里**一个字没提** |

---

## 1. 原始交接卡关于 Reasonix 的全部要求（原文）

`D:/r/交接卡-2026-11-25-原始完整版.md:81-105`

### 1.1 想法 A vs 想法 B 的裁决（第 85-98 行）

| 维度 | 想法 A：从零手搓 | 想法 B：抄 Reasonix |
|---|---|---|
| 可信度 | 低——projkit 手搓已证明=半成品，没人真用过 | 高——真实用户验证过 |
| 实现 | Rust/Node 从零造 diff/merge/rebase | Rust/Node 重写 Reasonix 的成熟设计 |
| 踩坑 | 全重踩（worktree 串库、CRLF、密钥泄漏） | 有现成答案（只读白名单、环境隔离） |
| 依赖 | 完全自控 | 底层依赖系统 git |
| 结论 | ❌ 死路 | ✅ **该走的路** |

> **最终结论：用 B 的成熟设计，实现 A 的目标。**
> - A 的目标对（原生 + 固化工具 + 自动 init/commit/备份/回滚），保留。
> - A 的手段错（从零手搓），projkit 已证明是死路。
> - **B 的手段对（抄 Reasonix 成熟设计），但取向要改**：Reasonix 是"防智能体"（只读白名单、写操作留给宿主），Xueer 要的是"智能体自动管版本"，**所以抄它的技术、换它的取向**。

### 1.2 ★ 要抄的四样（第 99-103 行原文）

> **Reasonix 值得抄的四样（用 Rust/Node 重写）**：
> 1. 系统 git + 版本库抽象（探测 .git/.jj/.hg/.svn）
> 2. **git 只读白名单**（精确到 flag，防智能体偷密钥、搞破坏）
> 3. **checkpoint 快照**（改前存照、按轮次回退）
> 4. **worktree 环境隔离**（跑 git 前清 GIT_INDEX_FILE 等，防并行串库）

### 1.3 ★ 点名的三处源码（第 105 行原文）

> 源码位置：`D:/Reasonix-Project/DeepSeek-Reasonix-studio/`（`internal/base/fileutil/vcs.go`、`internal/safety/shellsafe/git_readonly.go`、`docs/GIT_STORAGE_ENVIRONMENT.md`）

---

## 2. 事实核对：点名的三处，AI 实际读的是别处

| 交接卡点名的 | 实际行数 | **AI 今天读过吗** |
|---|---|---|
| `internal/base/fileutil/vcs.go` | **48 行** | ❌ **没读** |
| `internal/safety/shellsafe/git_readonly.go` | **154 行** | ❌ **没读** |
| `docs/GIT_STORAGE_ENVIRONMENT.md` | **83 行** | ❌ **没读** |
| **合计** | **285 行** | — |

**AI 今天实际读的是这四个包**（在 `internal/platform/` 下，不在交接卡点名范围里）：

| 包 | 行数 | 读的时间 |
|---|---|---|
| `gitcmd` | 2797 | 11:00-11:20 |
| `gitcommit` | 1206 | 11:00 |
| `gitpush` | 744 | 12:00 |
| `gitstatus` | 2220 | 未读（只用了它的 `git status` 语义） |
| **合计** | **6967 行** | — |

> **量级：285 : 6967 ≈ 1 : 24。**
> 交接卡指的那三处是 Reasonix 的**边缘小工具**；AI 抄的是它的**核心子系统**。
> **方向一致，落点完全不同。**

---

## 3. 逐条对照：四样

### 3.1 样一：系统 git + 版本库抽象（探测 .git/.jj/.hg/.svn）

**交接卡指的**：`internal/base/fileutil/vcs.go`（48 行）

```go
// vcsStores is the declared table, in probe order. A store is not the work
// product — `git status` alone rewrites the index — so nothing downstream may
// read a change under one as evidence the tree was touched.
var vcsStores = []VCSStore{
	{Dir: ".jj", Name: "jj"},
	{Dir: ".git", Name: "git"},
	{Dir: ".hg", Name: "hg"},
	{Dir: ".svn", Name: "svn"},
}
```

三个函数：`VCSStores()` / `IsVCSStoreDir(name)` / **`UnderVCSStore(path)`**

**我实际做的**：`crates/host-core/src/git/badge.rs`（125 行）

| | Reasonix（`vcs.go`） | 我（`badge.rs`） | 判定 |
|---|---|---|---|
| 支持的 VCS | `.jj` / `.git` / `.hg` / `.svn`（**4 种，有探测顺序**） | **只有 `.git`** | ❌ 缺 3 种 |
| 探测顺序 | 显式表，`.jj` 优先（因为 jj 和 git 共存时两个都留着） | 无 | ❌ 缺 |
| `UnderVCSStore(path)` | 判路径**是否落在 VCS 存储目录内** | **没有** | ❌ **缺（真洞）** |
| 注释里的那个语义 | 「store 不是工作产物——`git status` 本身就会改写 index——**所以下游不许把 store 下的变化当成工作树被改动的证据**」 | 无 | ❌ **缺（真洞）** |

**实测证据**：

```
grep -rn "\.jj\|\.hg\|\.svn" crates/host-core/src/ packages/agent-runtime/src/
→ 空
```

**为什么 `UnderVCSStore` 是真洞，不是我在挑刺**：

Reasonix 那句注释说的是一件具体的事 —— **`.git/index` 会被 `git status` 自己改写**。所以任何"监听文件变化然后告诉 AI 你的工作区被改了"的机制，**都必须先把 `.git/` 内部的路径排除掉**，否则 AI 每次跑一次 status 就"发现"工作区被改了。

**我今天的徽标用 `status --porcelain`，它不报 `.git/` 内部变化，所以现在没爆。**
**但这正是清单 0.7 里那个还没做的项 —— "变更树 UI"（alpha 的 `file-tree.tsx` 文件级 M/A/D/R/C/U 色标）一旦做出来，这个洞立刻开。**

---

### 3.2 样二：git 只读白名单（精确到 flag，防智能体偷密钥、搞破坏）

**交接卡指的**：`internal/safety/shellsafe/git_readonly.go`（154 行）

**这是干什么的**：判定一条 `git ...` 命令**是不是只读**，给 AI 的 Bash 通道用。

具体精度（读原文）：

| 子命令 | 只读形式 | 明确排除 |
|---|---|---|
| `branch` | `-l` `--list` `-a` `-v` `--show-current` `-i` `--contains` `--merged` `--points-at` 等 | **`-d` 不是只读**（`git branch name` 也不是） |
| `remote` | `-v` / `show -n` / `get-url` | 其他不是 |
| `config` | 只允许读**一个** key，且 **key 名含 `credential`/`extraheader`/`token`/`password`/`insteadof`/`signingkey`/`secret` 的直接拒绝** | 列表、正则、URL 匹配全拒（会把用户级配置整份摆到模型面前） |
| `stash` | 只允许 `list` / `show` | `drop`/`clear` 不是 |

**我实际做的**：`crates/host-core/src/git/executor.rs`（552 行）—— **选项黑名单**

| | Reasonix 只读白名单 | 我的选项黑名单 |
|---|---|---|
| 逻辑 | **白名单**：只允许明确列出的形式 | **黑名单**：禁止已知的危险选项 |
| 拦的是 | **AI 执行的 git 命令**（Bash 通道） | **我们工具内部调的 git** |
| 防的目标 | **AI 偷密钥**（`git config --get credential.helper`）**+ AI 搞破坏**（`git branch -d`、`git stash drop`） | git 自己跑未指定程序（`-c`/`--exec`/`--upload-pack`） |
| 精确度 | **精确到 flag**、能区分 `branch -l` 和 `branch -d` | 粗：按选项 bundle 匹配 |

**我做的这一样是"另一条路线"，不是同一件事的两版**：

> **Reasonix 的前提是"AI 自己会敲 git 命令"。**
> **我们的前提是"AI 根本不碰 git 语法"** —— 10 个固化工具，参数写死在代码里。

**这个替代确实更彻底。但它留了一个洞：**

**实测**：

```
grep -rn "git" crates/host-core/src/tools/shell.rs | grep -iE "block|deny|forbid|reject|readonly"
→ 空
```

**`Bash` 工具今天仍然允许 AI 手搓 `git config --get credential.helper` 去读凭据。**
Reasonix 的 `git_readonly.go` 正是为了堵这个洞而写的（它的 `gitSecretKeys` 列表把 `credential`/`token`/`password`/`insteadof`/`signingkey`/`secret` 全列了）。

**我们这边有一个相关但不等价的东西**：`git/secrets.rs`（1239 行）—— 它是**提交前的敏感内容闸门**，拦的是"把密钥提交进去"，**不是**"读出密钥"。

> **结论：样二没有完全覆盖。**
> - AI 走固化工具这条路：✅ 比 Reasonix 更彻底
> - AI 走 Bash 手搓这条路：❌ **没有任何拦截**，这是今天开着的洞

---

### 3.3 样三：checkpoint 快照（改前存照、按轮次回退）

**交接卡指的**：源码位置没给（只写了功能）。

**我实际做的**：

| | 交接卡要求 | 我做的 |
|---|---|---|
| 快照时机 | 「**改前**存照」 | 「**回合后**存照」（`auto-checkpoint.ts` 挂在 `case "agent_end"`） |
| 机制 | — | `git stash create` → 写 `refs/xueer/checkpoints/<ms>-<label>` ref |
| 按轮次回退 | ✅ | ✅（`GitRollback` + 桌面端「回退到这里」） |

**差别是真的，但我的更灵活**：

- **改前存照**：每回合开始前存一份"干净基线"，出事退到基线 —— **只有一个安全起点**
- **改后存照**：每回合结束存一份"这回合做完的样子" —— **能退到任意一格**

**但"改前"这个安全网我确实没有**：万一 AI 在**一个回合中途**把工作区搞坏（写了一半、语法错误、文件截断），改后存照存下来的是**坏的**那一格。

> **判定：功能在，但时机不同。**"改前存照"这个语义没实现 —— 不过按回合粒度，AI 中途改坏的情况会被下一回合的 checkpoint 覆盖，**风险有兜底但不是零**。

---

### 3.4 样四：worktree 环境隔离（跑 git 前清 GIT_INDEX_FILE 等，防并行串库）

**交接卡指的**：`docs/GIT_STORAGE_ENVIRONMENT.md`（83 行）—— 清 **3 个**变量：

> `GIT_INDEX_FILE` / `GIT_OBJECT_DIRECTORY` / `GIT_ALTERNATE_OBJECT_DIRECTORIES`

文档里的关键论证：

> 「仅固定 Git 目录和 common 目录，**不能覆盖这些变量指定的索引和对象存储**。旧实现创建另一个 worktree 时可改写外部索引；对象也可写入其他目录，或从继承的备用目录读取。」

**我实际做的**：`crates/host-core/src/session_worktrees/git.rs` 的 `REDIRECT_ENV` —— 清 **10 个**变量：

```
GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, GIT_OBJECT_DIRECTORY,
GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_NAMESPACE, GIT_CEILING_DIRECTORIES,
GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT
```

**判定：✅ 覆盖，而且更多。**

**但必须说清**：这 10 个变量**是继承 pi 血统时就有的，不是我今天加的**。今天我对这个文件的全部改动是 **+19 行**（加了一个 `output_with_env` 方法，为了 push 能传 `GIT_ALLOW_PROTOCOL` 和 askpass）。

> **所以样四的状态是：功能早已具备，今天我只是复用了它。**
> **如果按"今天抄了什么"算，样四不在今天的账上。**

---

### 3.5 四样总表

| # | 交接卡要求 | 今天的状态 | 判定 |
|---|---|---|---|
| **1** | 版本库抽象（4 种 VCS + `UnderVCSStore`） | 只有 git；**`UnderVCSStore` 缺失** | ❌ **缺（真洞，做变更树时会爆）** |
| **2** | git 只读白名单（防 AI 偷密钥/搞破坏） | 用"固化工具"替代了主路径；**Bash 手搓路径无拦截** | ⚠️ **主路径覆盖，副路径有洞** |
| **3** | checkpoint 快照 | ✅ 有，**但改后不是改前** | ⚠️ **时机不同** |
| **4** | worktree 环境隔离 | ✅ 清 10 个变量（交卡指 3 个）—— **继承来的** | ✅ **早就有** |

---

## 4. 交接卡完全没提、但今天做了的 7 项

| # | 做了什么 | 行数 / 位置 |
|---|---|---|
| 1 | **driver fail-closed**（仓库自定义 filter/merge driver 全部中和，名字含 `=` 无法寻址时硬失败） | `git/executor.rs` |
| 2 | **commit 语义**：冻结树 → 指纹复检两次 → 敏感闸门 → `commit-tree --no-gpg-sign` → `update-ref` CAS 写 HEAD（**不跑 hook、不签名**） | `git/tools.rs` |
| 3 | **两段式 push**：先离线读计划 → 用户确认 → 执行前重读计划比对，仓库变了就拒 | `git/push.rs` 424 行 |
| 4 | **scratch 仓库推送**：真 objects + alternates，推的提交一样但仓库自己的 credential helper / sshCommand / 钩子**全部不过去** | `git/push.rs` |
| 5 | **传输白名单** `GIT_ALLOW_PROTOCOL=https:ssh:git` + 六道协议拒绝（本地路径/远程助手/横杠开头/未知 scheme/单字母盘符/未知协议） | `git/push.rs` |
| 6 | **敏感内容闸门**：12 条敏感文件名 + 14 类凭据形状，提交前拦截 | `git/secrets.rs` 1239 行 |
| 7 | **桌面端可视化**：徽标 + 历史面板 + 一键回退（二次确认）+ 备份到远程（两步确认）+ 9 语种 i18n | `apps/desktop/src/features/chat/composer/` |

---

## 5. 交接卡里那条"取向"要求 —— 做到了

> **「B 的手段对（抄 Reasonix 成熟设计），但取向要改：Reasonix 是'防智能体'…Xueer 要的是'智能体自动管版本'，所以抄它的技术、换它的取向。」**

**对照实际：**

| | Reasonix 的取向 | 我们的取向 | 换了吗 |
|---|---|---|---|
| **谁执行 git** | 智能体**不能**写，只读白名单挡着 | 智能体**自己**调 10 个固化工具写 | ✅ 换了 |
| **写操作归属** | 留给宿主，智能体只能看 | 宿主托管，智能体通过工具发起 | ✅ 换了 |
| **用户看到什么** | 面向程序员的 git 语义 | 全中文、零 git 术语、点徽标就能退 | ✅ 换了 |
| **底层依赖** | 系统 git | 系统 git（**没引入 gix**） | ✅ 一样 |

**判定：✅ 交接卡最核心的那句"抄技术、换取向"，做到了。**

---

## 6. 结论

### 6.1 做到的

- ✅ **取向**（抄技术、换取向）—— 交接卡最核心的一条
- ✅ **样四**（worktree 环境隔离）—— 覆盖且更多，但**继承来的**
- ✅ **样三**（checkpoint 快照）—— 功能在，时机不同
- ✅ **10 个固化工具 + 全中文界面 + 主人实测通过** —— 交接卡 P1 四件事全齐
- ✅ **56 个测试全绿、1.3.2 打包、主人实测通过**

### 6.2 没做到的（真缺口，不找补）

| 缺口 | 严重度 | 说明 |
|---|---|---|
| **样一：VCS 多类型抽象 + `UnderVCSStore`** | **中，且会随"变更树 UI"放大** | 我们只认 git；`.jj`/`.hg`/`.svn` 不支持；**"别把 `.git/` 内的变化当成工作区被改"这个语义完全没有** |
| **样二：Bash 通道的 git 白名单** | **中，安全相关** | AI 仍可手搓 `git config --get credential.helper` 读凭据。Reasonix 的 `git_readonly.go` 正是堵这个的 |
| **样三："改前存照"** | 低 | 我是回合后存照，回合中途改坏的情况靠下一回合兜底 |
| **交接卡点名的三处源码，一处没读** | — | 方向一致、落点不同：285 行 vs 6967 行 |

### 6.3 一句话

> **交出的是同一款 Reasonix 的两半：交卡指的是它的"边缘防御层"（285 行），我抄的是它的"核心子系统"（6967 行）。**
> **核心那半我做得比交卡要求的更远；防御那半有两个真实的洞 —— `UnderVCSStore` 和 Bash 通道的 git 白名单。**

---

## 附录 · 本文件的核对方式

```bash
# 交接卡点名的三处（AI 当时一处没读）
cd "/d/Reasonix-Project/DeepSeek-Reasonix-studio"
wc -l internal/base/fileutil/vcs.go internal/safety/shellsafe/git_readonly.go docs/GIT_STORAGE_ENVIRONMENT.md
# → 48 / 154 / 83 = 285

# AI 实际读的四包
for d in gitcmd gitcommit gitpush gitstatus; do
  echo "$d: $(find internal/platform/$d -name '*.go' | xargs wc -l | tail -1 | awk '{print $1}')"
done
# → 2797 / 1206 / 744 / 2220 = 6967

# 缺口一：我们没有 VCS 多类型支持
cd /d/nivalis-source
grep -rn "\.jj\|\.hg\|\.svn" crates/host-core/src/ packages/agent-runtime/src/   # → 空

# 缺口二：Bash 通道没有 git 限制
grep -rn "git" crates/host-core/src/tools/shell.rs | grep -iE "block|deny|forbid|reject|readonly"   # → 空

# 样四：我们清 10 个变量
grep -A 12 "const REDIRECT_ENV" crates/host-core/src/session_worktrees/git.rs

# 今天对地基的全部改动 = 19 行
git diff --stat d197ecd..HEAD -- crates/host-core/src/session_worktrees/
```

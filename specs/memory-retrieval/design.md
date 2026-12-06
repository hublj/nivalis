# 记忆检索插入 设计文档

状态：待批准
日期：2026-12-06
基线：main @ 11390a2 (v1.9.3)
需求：[requirements.md](./requirements.md)

## ① 概述

把"存好的记忆在对话相关时自己出现在最新一轮"这条链修通，并让命中变成可验证的事实。

三处改动，风险从低到高：检索质量（分词/地板/精度门）、注入语义（去重窗口/预算）、可观测性（回执/面板）。

system prompt 零改动，`MemoryEntryRecord` 零改动，`MemorySearch|Save|Delete` 契约零改动。

## ② 架构：模块划分与调用方向

```text
runtime.prepareTurn
  ├─ buildRetrievalQuery(history, current)      ← 新增 memory-query.ts
  │     └─ query = 本轮 + 最近 2 轮用户消息
  ├─ host.call("memory.list",  scope)            ← 已有，不动
  └─ host.call("memory.search", {query})         ← 已有，query 换成上下文
        ↓ host-core
        memory::search_memories
          ├─ search_tokens        ← 改：CJK bigram-only + 停用词精确裁剪
          ├─ score_entry          ← 不改（BM25 主体）
          └─ strong_match         ← 新增：精度门
        ↑
  ├─ selectUnseenMemoryLines(fresh, recentTurns) ← 改：窗口去重
  ├─ applyRecallBudget(blocks, 2400)             ← 新增 memory-recall-budget.ts
  ├─ retrievalMemoryPrompt + <memory-recall>     ← 改：带结构化回执
  └─ memoryText + userContent                    ← 不改（仍在本轮 user 消息前部）
```

调用方向单向：runtime → host RPC → memory 模块。新增两个文件都在 `packages/agent-runtime/src/`，不反向依赖 core，不与其他功能模块互相引用（满足星型依赖）。

## ③ 组件与接口

### 3.1 `memory-query.ts`（新增）

```ts
/** 检索词 = 本轮 + 最近 N 轮用户消息，剥掉旧回执标记。 */
export function buildRetrievalQuery(
  messages: readonly { role: string; content: unknown }[],
  current: string,
  window: number,          // 默认 2
): string

/** 剥掉历史上注入的 <memory-recall>…</memory-recall> 块。 */
export function stripRecallBlocks(text: string): string
```

输入：`state.messages`（本轮消息尚未创建）+ 本轮原文。
输出：单行字符串，各段以空格连接，总长截断到 4000 字符（检索侧自有 2000 字符上限，留余量）。
异常：不抛错。空输入返回 `""`，调用方按"无检索"处理。

### 3.2 `memory-injection.ts`（改）

```ts
export type MemoryLine = { id?: string; line: string };

/** 只看最近 window 条用户消息，不再扫全会话历史。 */
export function selectUnseenMemoryLines(
  lines: readonly MemoryLine[],
  recentUserTexts: readonly string[],
): MemoryLine[];
```

契约变化：第二个参数从 `string`（全会话拼接）变为 `string[]`（最近 N 条）。这是本设计唯一的既有函数签名变更，调用点只有 `runtime.ts` 一处。
空值：`recentUserTexts` 为空 → 全部返回（等同首次注入）。
异常：不抛错。

### 3.3 `memory-recall-budget.ts`（新增）

```ts
export type RecallCandidate = { id: string; title: string; content: string };

/** 按字符预算裁剪，返回入选条目与被裁条数。 */
export function applyRecallBudget(
  candidates: readonly RecallCandidate[],
  budgetChars: number,     // 默认 2400
): { selected: RecallCandidate[]; omitted: number };
```

策略：按顺序累加 `title + content` 长度；单条超预算时按剩余额度裁剪其 content 并保留（标记 `truncated`）；额度耗尽后全部计入 `omitted`。
空值：空数组返回 `{ selected: [], omitted: 0 }`。

### 3.4 `retrieval-memory-prompt.ts`（改）

```ts
export type RecallReceipt = { hits: number; omitted: number };

export function retrievalMemoryPrompt(
  content?: string,
  receipt?: RecallReceipt,
): string | undefined;
```

输出首行变为 `<memory-recall hits="2" omitted="0">`，末行 `</memory-recall>`。
`receipt` 缺省时保持现有行为（向后兼容，现有 2 个测试不改断言）。

### 3.5 `memory.rs`（改）

```rust
// 改：CJK 只出 bigram + 单字兜底，不再把整段中文当一个 token
fn search_tokens(query: &str) -> Vec<(String, f64)>

// 新增：精度门
fn strong_match(query_terms: &[(String, f64)], matched: &[String]) -> bool

// 改：地板 0.45 → 0.35，并在 scored 过滤前插入精度门
pub(crate) fn search_memories(...) -> Result<Vec<MemoryEntryRecord>>
```

`SEARCH_RELATIVE_FLOOR`：0.45 → 0.35（实测值，见 ⑥）。
`SEARCH_MIN_SCORE`：0.05 不变。
新增 `SEARCH_MATCH_GATE: usize = 2`。

### 3.6 面板（跨包，最后做）

`PayloadSignature.memoryLines: number` 保持不变（兼容），新增可选字段：

```ts
memoryReceipt?: { hits: number; carried: number; reason?: string };
```

`ContextPayloadPanel` 在 `memory` 变更项旁渲染 `命中 N · 携带 M`。字段可选，未提供时退化为现有行为。

## ④ 数据模型

**不改。** `MemoryEntryRecord` 字段集合保持 8 个必填 + 5 个可选，无新增无删除，无迁移。

回执与预算只存在于内存中的本轮对象，不持久化（R11 的"最近 10 轮留痕"为进程内环形缓冲，重启即弃，不落盘）。

缓存键：`search_memories` 每次调用实时扫描，无索引、无缓存条目，因此无失效策略问题。规模上限 500 条，实测语料 11 条，见 ⑥ 性能。

## ⑤ 错误处理

| 环节 | 失败表现 | 处理 |
|---|---|---|
| `memory.list` / `memory.search` RPC 失败 | 抛错 | 现有 `try/catch` 返回 `[]`，本轮无记忆，不阻断对话（保持现状） |
| `buildRetrievalQuery` 输入异常 | 空串或非法类型 | 退化为只用本轮原文；本轮原文也为空则跳过检索 |
| 预算裁剪后 selected 为空 | 有候选但全被裁 | 不注入块，`omitted` 记入回执，面板显示"预算裁剪" |
| 回执与实际不符 | 解析失败 | 回执取实际组装结果的计数，解析失败记 `hits=-1` 并在面板标异常，不静默 |
| host-core 不可用 | 连接断开 | 现有 `onClose` 通道处理，与记忆无关 |

超时：沿用 RPC 既有超时（`rpcTimeoutMs`），不为记忆单独设超时。
重试：不重试。记忆是增强项，失败即降级为"本轮无记忆"。
降级：任一环节失败，最终效果等价于未命中，`<memory-recall>` 不出现。

## ⑥ 测试策略

### 测什么

| 层 | 用例 | 判据 |
|---|---|---|
| Rust 单测 | 分词：`"数据库迁移"` → `数据/据库/库迁/迁移`（无整段） | 断言 token 列表 |
| Rust 单测 | 精度门：单个 bigram 命中被拒，两个命中通过 | 断言 `strong_match` 返回值 |
| Rust 单测 | 停用词精确裁剪后，`什么/为什么/怎么办` 仍返回空 | 现有测试**不改**，必须继续过 |
| Rust 单测 | 语义桥、IDF、rare token 排位 | 现有 4 个测试**不改**，必须继续过 |
| TS 单测 | 上下文 query：三轮对话，第 3 轮只回"继续"仍带第 1 轮话题 | 断言 query 字符串含前两轮 |
| TS 单测 | 窗口去重：连续 4 轮命中同一记忆 → 第 1、3 轮注入，第 2、4 轮不注入 | 断言注入次数序列 |
| TS 单测 | 预算：8 条 6000 字符 → 输出 ≤2400 且 `omitted>0` | 断言长度与 omitted |
| TS 单测 | 回执：必中轮次 → `hits="1"`；无关轮次 → 无块 | 断言文本 |
| 集成 | 真实语料：556 条历史发言抽 100 条跑准确率 | 人工判相关，准确率 ≥99% |

### 怎么测

- Rust：`cargo test -p host-core memory --locked`
- TS：`npx vitest run packages/agent-runtime/src/{memory-query,memory-injection,memory-recall-budget,retrieval-memory-prompt}.test.ts`
- 真实语料基准：独立脚本读 `~/.xueer/pi.sqlite`（只读），不进入仓库测试集

### 通过判据

1. 上述命令全绿，0 failed。
2. 现有 `stopword_only_queries_return_nothing` 等 5 个 Rust 测试**一行未改**仍通过。
3. 现有 `memory-injection.test.ts` 4 个用例按新签名更新后通过，断言语义等价。
4. 真实语料准确率 ≥99%（不含"本轮无命中"的轮次，只统计召回了的）。
5. system prompt 首请求 SHA-256 与改造前一致。

### 参数标定

`SEARCH_RELATIVE_FLOOR`、`SEARCH_MATCH_GATE`、预算 2400 三个值，用 50-100 条真实发言在 11 条与合并后 6 条两种语料上跑网格，取准确率最高、零命中最低的一组。标定脚本留在仓库外，结果写进本文件。

## 十项结论

| 项 | 结论 |
|---|---|
| 输入来源与格式 | `agent.state.messages`（本轮未创建）+ RPC 返回的 `entries: MemoryEntryRecord[]`（camelCase JSON） |
| 输出位置与消费方 | 本轮 user 消息前缀（模型消费）；回执同时进 `PayloadSignature`（面板消费） |
| 依赖与版本 | 无新依赖。仅用现有 `packages/shared` 的 RPC 类型 |
| 并发与重复提交 | `memory.list` 与 `memory.search` 并发（`Promise.all`，现状）；注入是纯函数，无共享状态；同一轮重复调用不产生副作用（`note_memories_used` 已是 best-effort） |
| 空值与超长输入 | 空 query → 跳过检索；超长 query 截断 4000 字符；超长记忆 content 由既有 `MAX_MEMORY_CONTENT_BYTES=16KB` 约束 |
| 对现有调用方的影响 | `selectUnseenMemoryLines` 签名变更，调用点 1 处（`runtime.ts`）；`retrievalMemoryPrompt` 新增可选参数，向后兼容；`PayloadSignature` 新增可选字段，向后兼容 |
| 复用评估 | 分词实现参考插件 `memory/model.js: tokens()`（项目内已运行）与 Reasonix `retrieval/bm25.go: Tokens()`；BM25 打分保留自有实现，不替换。被排除方案：整表删除停用词（会挂 `stopword_only_queries_return_nothing`，属降测试迁就实现）；地板降到 0.24（实测误召回 6-8 条） |
| 回滚步骤 | 3 步：① `git revert <commit>` ② `cargo test -p host-core memory` ③ 重启应用。新增两个文件可整体删除，主代码恢复原状 |
| 验收命令与预期输出 | `cargo test -p host-core memory --locked` → 19+N passed, 0 failed；`npx vitest run <4 个测试文件>` → 全 passed；面板显示 `命中 N · 携带 M` |
| 性能与资源占用 | 语料 ≤100 条、每条 ≤16KB 时全量扫描为微秒级；每轮新增开销为一次字符串拼接与一次线性扫描，不引入索引与缓存。`MAX_MEMORY_ENTRIES=500` 不变 |

## 设计决策与取舍

| 决策 | 取舍理由 |
|---|---|
| 在 user 消息层注入，不动 system prompt | 前缀缓存是最高优先级；system prompt 变一个字符，缓存从 token 0 失效 |
| 保留停用词表但精确裁剪 | 整体删除会让现有断言失效，等于改测试凑实现 |
| 加精度门而非提高地板 | 地板是全局一刀切，会误伤单词 query；精度门按"命中词数/词长"判断，更准 |
| 去重改窗口而非删除去重 | 完全不去重会让同一记忆每轮重复注入，token 成本线性上涨 |
| 预算 2400 字符 | 参考实现默认值，约 1200 汉字，容 6-8 条；单条记忆平均 300-500 字 |
| 回执走文本标记而非 RPC | 标记进模型上下文，模型知道这是记忆；同时可被面板和测试解析 |

## 不在本设计范围

记忆合并（数据治理，单独进行）、BM25 打分公式调整、语义桥扩充、插件侧改动、记忆设置页 UI 重做。

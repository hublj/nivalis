# 记忆检索插入 需求规格

状态：待批准
日期：2026-12-06
基线：main @ 11390a2 (v1.9.3)
关联：ADR 0300（Proposed）；参考实现 `D:\Reasonix-Project\DeepSeek-Reasonix-studio\internal\state\memory` 与 `internal/base/retrieval`

## 引言

让存好的记忆在对话相关时**自己出现在最新一轮里**，而不是等 agent 主动去搜；命中与否由记忆与对话内容的相关性决定，不由用户这一句话的字面决定。system prompt 前缀零改动。

## 现状与问题

| 事实 | 位置 | 证据 |
| --- | --- | --- |
| 检索链路每轮都在跑 | `packages/agent-runtime/src/runtime.ts:9919` | `memory.list` + `memory.search` 并发 |
| 检索词只取当前这一句 | `packages/agent-runtime/src/runtime.ts:9914` | `const query = input.text` |
| 注入块拼进用户消息前部 | `packages/agent-runtime/src/runtime.ts:9946` | `memoryText + rawContent` |
| **去重按全会话历史，命中一次即永久消失** | `packages/agent-runtime/src/memory-injection.ts:18` | `!historyText.includes(entry.line)` |
| host 侧检索正常 | `crates/host-core/src/memory.rs:594` | 用 v1.9.3 安装版 host-core 实测 `memory.list` 返回已挂载条目；BM25 对真实记忆召回正常 |

根因：注入过的记忆块进了 `historyText`，此后 `includes` 恒为 true，同一记忆永久不再注入。

## 需求条目

### R1 上下文检索词

**场景**：用户只回复"继续""好的"这类短语，但对话前几轮在聊某个具体话题。

WHEN 一轮用户消息开始处理
THEN 系统 SHALL 以「本轮用户消息 + 最近 N 轮用户消息」拼接文本作为检索 query，N 默认 2，可通过配置调整。

WHEN 本轮用户消息为空或纯空白
THEN 系统 SHALL 仍以上文窗口执行检索。

**验收判据**：构造三轮对话（第 1 轮谈"备份源代码"，第 2、3 轮只说"继续"），第 3 轮检索结果 SHALL 包含与"备份源代码"相关的记忆条目；改造前该轮检索为空。

### R2 命中只由相关性决定

**场景**：用户措辞很短、很泛，或与记忆用词不完全一致。

WHEN 执行检索
THEN 系统 SHALL 仅依据记忆与 query 的相关性得分决定命中，SHALL NOT 依据用户消息是否为短语、泛化表达或停用词构成而跳过检索。

**验收判据**：同一记忆在 query 为短语（如"继续"）与 query 为完整句（如"备份怎么做的"）两种情况下，命中判定只随相关性变化；代码检索 `genericRecallQuery` 一类措辞黑名单，命中条数 SHALL 为 0。

### R3 注入位置不变

WHEN 检索命中且存在未挂载匹配条目
THEN 系统 SHALL 将命中条目拼入本轮用户消息前部，位置与现状一致。

WHILE 注入发生
系统 SHALL NOT 修改 system prompt 的任何字符。

**验收判据**：改造前后对同一会话的首个请求，其 system prompt 文本 SHA-256 完全相同。

### R4 去重窗口

**场景**：同一条记忆连续多轮都相关。

WHEN 某记忆在最近 1 轮已注入
THEN 系统 SHALL 跳过该条目，不重复注入。

WHEN 某记忆超出最近 1 轮窗口且再次命中
THEN 系统 SHALL 允许其重新注入。

**验收判据**：构造连续 4 轮都命中同一记忆的对话，注入该条目出现在第 1 轮和第 3 轮，不出现在第 2 轮和第 4 轮；改造前仅第 1 轮出现。

### R5 注入预算

WHEN 单轮注入的记忆文本超过上限
THEN 系统 SHALL 按条均分预算裁剪，并在注入块末尾标注未注入条目数量。

**验收判据**：上限默认 2400 字符；构造 8 条均命中且总长 6000 字符的场景，注入块长度 SHALL ≤ 2400，且 SHALL 包含未注入条数说明。

### R6 挂载与检索分层不变

WHILE 记忆处于已挂载状态
系统 SHALL 通过常驻块注入，SHALL NOT 同时出现在检索块。

WHEN 记忆处于未挂载状态
系统 SHALL 仅通过检索块按相关性注入。

**验收判据**：`cargo test -p host-core memory` 中 `unmounted_entries_are_not_always_on` 与 `search_reaches_unmounted_entries_but_always_on_does_not` 保持通过。

### R7 agent 主动检索契约不变

WHEN agent 主动调用 MemorySearch
THEN 系统 SHALL 保持现有 `MemorySearch` / `MemorySave` / `MemoryDelete` 工具契约，参数与返回结构不变。

**验收判据**：`grep -c 'MemorySearch\|MemorySave\|MemoryDelete' crates/host-core/src/memory.rs` 命中条数与改造前一致；`cargo test -p host-core memory` 全绿。

### R8 存储结构不变

WHEN 本需求实施完成
`MemoryEntryRecord` 字段集合 SHALL 与改造前完全一致，SHALL NOT 新增或删除字段。

**验收判据**：`crates/host-core/src/memory.rs` 中 `struct MemoryEntryRecord` 的字段列表逐行比对无差异；无需数据迁移。

### R9 注入回执（结构化标记）

**场景**：用户想确认这一轮到底有没有命中记忆、命中了哪几条。

WHEN 系统向用户消息注入命中记忆
THEN 注入块 SHALL 以结构化首行开头，形如 `<memory-recall hits="2" omitted="0">`，并逐条给出 `id`、`score`、`matched`（实际命中的检索词）。

WHEN 本轮无命中
THEN 系统 SHALL NOT 注入任何记忆块，SHALL NOT 写入空块。

**验收判据**：构造一条必中记忆的轮次，用户消息前部 SHALL 出现 `<memory-recall hits="1"` 且该条带非空 `matched`；构造无关轮次，注入块 SHALL 为空。

### R10 命中明细常显

**场景**：用户打开上下文明细面板，想知道当前这一轮带了哪些记忆。

WHILE 会话任一轮结束
上下文面板 SHALL 显示本轮记忆命中条数与各条标题，SHALL NOT 仅在条数变化时才显示。

WHEN 本轮无命中
面板 SHALL 显示"本轮无命中"，SHALL NOT 留空或沿用上一轮数值。

**验收判据**：连续两轮都命中数量相同的记忆，面板在第二轮仍显示条数与标题（改造前第二轮不显示）；点开可看到标题文本，而非仅一个数字。

### R11 命中留痕

WHILE 会话进行
系统 SHALL 在会话诊断中保留最近 10 轮的命中记录：轮次序号、命中 id、标题、score、matched。

**验收判据**：连续 12 轮后，可读取最近 10 轮的命中记录，且每轮记录字段完整；记录不写入 system prompt、不进入模型请求。

### R12 入请求实测回执（链路闭合）

**场景**：用户要确认"命中了"之后，这条记忆是否真的出现在**本轮发出去的那个请求**里。

WHEN 一轮请求完成组装并即将发往模型
THEN 系统 SHALL 从**实际组装结果**（不是命中列表）读回记忆块，解析其 `hits` 与该轮命中条数比较，记录三元组：命中条数、实际携带条数、差异原因。

WHEN 实际携带条数小于命中条数
THEN 系统 SHALL 明确记录差异来源，取值限于：去重窗口、字符预算裁剪、条数上限、文本截断。

WHEN 实际携带条数为零而命中条数大于零
THEN 系统 SHALL 将该轮标记为异常并记录阻断环节名称，SHALL NOT 静默丢弃。

**验收判据**：
- 构造必中 1 条的轮次，回执 SHALL 为 `hits=1 carried=1`，且从发送的消息对象中直接检索到该条标题文本。
- 构造命中但被去重吃掉的轮次，回执 SHALL 为 `hits=1 carried=0`，差异原因 SHALL 为"去重窗口"。
- 构造总长超预算的轮次，回执 SHALL 为 `hits=8 carried=4`（示例），差异原因 SHALL 为"字符预算裁剪"。
- 任意轮次，异常标记条数 SHALL 为 0；出现非零即为不合格。

### R13 回执可交叉验证

WHILE 任一轮结束
上下文面板 SHALL 同时显示命中条数与实际携带条数，两者的差值 SHALL 可展开查看逐条原因。

**验收判据**：面板文本中同时出现 `命中 2` 与 `携带 2`；当二者不等时，展开项列出每条被排除的记忆 id 与原因。

## 不在本需求范围

- BM25 分词与停用词表改造（另立需求，参考 `retrieval/bm25.go`）
- host 侧时效加权、importance、图邻接扩展（缺字段，需数据结构变更）
- 语义桥扩充
- 记忆设置页 UI 变更

## 待确认

1. R1 的 N 默认取 2 是否合适，或改为"最近 3 轮"。
2. R5 字符上限 2400 是否沿用参考实现默认值。

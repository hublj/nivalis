# Changelog

版本号规则：新增功能升次版本，修复缺陷升修订号，不兼容变更升主版本。

## 1.10.0 — 2026-12-06

### 新增功能

**记忆检索插入：相关记忆自动出现在当前这一轮**

以前记忆只有两种状态：挂载了每轮都在，没挂载就永远不出现。现在没挂载的记忆也会在话题相关时自动插入当前轮，插在用户消息前，system prompt 一个字节没动。

怎么用：不用管。在「设置 → 记忆」里存好的记忆，聊到相关内容时会自己出现。上下文明细面板里能看到这一轮插了几条、哪几条。

**`MemoryMerge`：合并多条记忆并保留指定条目的编号**

```
MemoryMerge {
  ids:    [A, B, C, D, E],     // 要合并的条目
  keepId: A,                    // 身份留在哪一条
  content: "合并后的内容"
}
```

A 原地改写，编号、创建时间、挂载开关全部保留；B–E 删除。不是「删五条再新建一条」。

怎么用：直接说「把这几条合并成一条」，或指定「留在 XX 那条上」。

**上下文面板显示记忆命中明细**

每轮显示 `记忆 2 条` 并列出标题。以前条数不变就一片空白，看不出「命中了」和「没命中」的区别。

### 修复问题

**记忆注入一次后永久不再出现**

原现象：一条记忆在第一轮被注入后，之后整个会话都不再出现，哪怕话题再次相关。原因是去重时对比了整个会话的全部历史文本。

现在只对比最近 `MEMORY_DEDUPE_TURNS = 1` 轮。

**中文查询大量零命中**

原现象：`这个功能怎么测` 这类正常提问检索不到任何记忆。原因中文整句被当作单个词索引，只有逐字重复才能匹配。

现在中文按相邻两字切分（bigram）索引，单字查询保留单字兜底。

**正文命中被标题判据挡住（已于本版内撤回）**

过程记录：曾把小语料的匹配判据收紧为「命中词必须出现在标题或关键词里」，实测召回从 339 条降到 158 条，但砍掉的包含真实的正文命中。已撤回，正文命中恢复。标题在排序时仍按 3 倍权重计分，不影响能否命中。

**已挂载记忆可能被重复插入（加固）**

「已挂载的不再走检索」原先是 runtime 里一段内联过滤，没有测试覆盖。现提取为 `excludeMounted` 并补三条用例，防止后续重构改坏导致同一轮出现两条相同记忆。

### 影响范围

- `crates/host-core/src/memory.rs`：分词、精度门、`merge_memories`、工具路由、停用词表
- `crates/host-core/src/rpc/mod.rs`：新增 `memory.merge`
- `crates/host-core/src/tools/mod.rs`：`MemoryMerge` 工具声明
- `packages/agent-runtime/src/memory-query.ts`、`memory-injection.ts`、`memory-recall-budget.ts`、`retrieval-memory-prompt.ts`、`runtime.ts`
- `packages/shared/src/context-view.ts`：`ContextPayloadChange.titles`
- `apps/desktop/src/features/chat/context-view/ContextPayloadPanel.tsx`
- 规格：`specs/memory-retrieval/`、`specs/memory-merge/`

### 兼容性

- 数据库 schema 无变更，无迁移
- `memory.save` / `memory.delete` / `memory.list` / `memory.search` 行为不变
- 新增 RPC 方法与 agent 工具，向后兼容

### 已知限制

- 小语料（少于 5 条记忆）下文档频率无法区分，召回精度约 87%，未达到 99%。语料增长到 20–30 条后由 IDF 判据接管。

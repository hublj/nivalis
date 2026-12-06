# 记忆合并 设计文档

## ① 概述

新增 `memory.merge` RPC 与 `MemoryMerge` agent 工具。一次调用完成「在保留编号上改写 + 删除其余编号」，中间不落任何中间态，不做部分写入。

## ② 架构

```
Electron Main / agent 工具
        ↓ RPC "memory.merge"
rpc/mod.rs 分发
        ↓
memory::merge_memories(db, input)
        ├─ 校验（R1 R6 R7）
        ├─ 计算保留项与删除集合
        ├─ 单次 load_entries → 内存改写 → 单次 store_entries
        └─ 返回 MergeOutcome { entry, removed }
```

依赖方向不变：Agent 工具 → host 内核，无反向依赖。合并逻辑落在 `memory.rs`，不进 RPC 层，避免 RPC 层出现业务规则。

## ③ 组件与接口

### `MemoryMergeInput<'a>`

```rust
pub(crate) struct MemoryMergeInput<'a> {
    pub ids: &'a [&'a str],        // 待合并编号，必须非空、去重后非空
    pub keep_id: &'a str,          // 保留哪个身份，必须属于 ids
    pub title: &'a str,            // 合并后的标题（空则沿用保留项原标题）
    pub content: &'a str,          // 合并后的正文，必填非空
    pub keywords: Option<&'a str>, // 合并后的关键词（None 则沿用保留项原值）
}
```

### `MemoryMergeOutcome`

```rust
pub(crate) struct MemoryMergeOutcome {
    pub entry: MemoryEntryRecord, // 合并后的保留项
    pub removed: Vec<String>,     // 被删除的编号
}
```

### `memory::merge_memories(db, input) -> Result<MemoryMergeOutcome>`

异常：
- `ids` 为空 → `Err("memory merge needs at least one id")`
- `content` 去空白后为空 → `Err("memory merge needs content")`
- `keep_id` 不在 `ids` 中 → `Err("keep id must be one of the merged ids")`
- `ids` 中有不存在的编号 → `Err("memory not found: <id>")`
- 写盘失败 → 原样透出错误，内存改动不落地（load 后改内存，store 一次）

### RPC `memory.merge`

参数：`ids: string[]`、`keepId: string`、`title?: string`、`content: string`、`keywords?: string`

返回：`{ entry: MemoryEntryRecord, removed: string[] }`

### Agent 工具 `MemoryMerge`

参数同 RPC。执行后返回 `{ id, title, removed }` 摘要。

## ④ 数据模型

不新增字段，不改 schema，不做迁移。复用 `MemoryEntryRecord`，只改 `title` / `content` / `keywords` / `updated_at`。

保留项字段处理：

| 字段 | 处理 |
|---|---|
| `id` | 不变（`keep_id`） |
| `created_at` | 不变 |
| `enabled` | 不变 |
| `scope` / `project_path` / `session_id` | 不变（沿用保留项） |
| `source` | 设为调用方来源 |
| `use_count` / `last_used_at` | 不变 |
| `title` / `content` / `keywords` | 写入新值 |
| `updated_at` | 当前时间 |

## ⑤ 错误处理

- 所有校验在改动内存之前完成，任一项不过直接返回，存储不动（R6 R7）
- 只调用一次 `store_entries`，避免部分写入
- RPC 错误码沿用现有 `rpc_err(1000, message, "INTERNAL")` 约定

## ⑥ 测试策略

单元测试（`memory.rs` 的 `tests` 模块），覆盖 R1–R7：

1. 正常合并 3 条 → 剩 1 条，`id` 与 `keep_id` 相等，`created_at` 保留，`enabled` 保留
2. `keep_id` 不在集合 → 报错且存储不变
3. 集合含不存在的编号 → 报错且存储不变
4. 空集合 → 报错
5. 单条集合 → 只改写不删除
6. 合并后总条目数 = 原数量 − (集合大小 − 1)

通过判据：`cargo test -p host-core memory --locked` 全绿。

## 十项结论

| 项 | 结论 |
|---|---|
| 输入来源与格式 | RPC / 工具参数，`ids: string[]`、`keepId: string`、`content: string` |
| 输出位置与消费方 | RPC 返回给 Electron Main；工具返回给 agent；不写文件 |
| 依赖与版本 | 仅用现有 `anyhow`、`serde`；无新依赖 |
| 并发与重复提交 | 单次 `store_entries` 覆盖式写入，与现有 `save_memory` 同语义；重复调用等价于再合并一次，幂等 |
| 空值与超长输入 | `content` 空则报错；超长沿用 `MAX_MEMORY_ENTRIES` 与现有清洗逻辑，不额外截断 |
| 对现有调用方影响 | 新增 RPC 与工具，不改 `memory.save` / `delete` / `list` / `search` 行为；无迁移 |
| 复用评估 | 复用 `load_entries` / `store_entries` / `clean_title`；被排除方案：在 RPC 层拼 save+delete 多次调用——会产生中间态，失败时半完成 |
| 回滚步骤 | `git revert` 本次提交；已合并的数据无法自动还原，但合并本身按 R 条目不新增，回滚只影响能力不影响数据 |
| 验收命令与预期 | `cargo test -p host-core memory --locked` → 全绿；新增用例数 = 6 |
| 性能与资源 | 一次读全表 + 一次写全表，与现有 save 相同；记忆上限 `MAX_MEMORY_ENTRIES`，无额外开销 |

# 记忆合并 任务清单

按依赖排序，每条一次可验证。

## T1 合并核心函数

- 对应需求：R1 R2 R3 R4 R5 R6 R7
- 落点：`crates/host-core/src/memory.rs`，新增 `MemoryMergeInput`、`MemoryMergeOutcome`、`merge_memories`
- 做法：先全量校验（空集合、空正文、`keep_id` 归属、编号存在性），全部通过后再改内存，只调一次 `store_entries`
- 验收：`cargo build -p host-core` 通过

## T2 合并单元测试

- 对应需求：R1–R7
- 落点：`crates/host-core/src/memory.rs` 的 `tests` 模块，6 条用例
- 验收：`cargo test -p host-core memory --locked` 新增 6 条全过，原有 23 条不回归

## T3 RPC 分发

- 对应需求：R1 R2 R3
- 落点：`crates/host-core/src/rpc/mod.rs`，新增 `"memory.merge"` 分支
- 做法：解析 `ids` / `keepId` / `title` / `content` / `keywords`，调 `merge_memories`，返回 `{ entry, removed }`；错误沿用 `rpc_err(1000, …, "INTERNAL")`
- 验收：`cargo build -p host-core` 通过

## T4 Agent 工具

- 对应需求：R1 R2 R3
- 落点：`crates/host-core/src/memory.rs`，`is_memory_tool` 增加 `MemoryMerge`，`execute_memory_tool` 增加分支，返回 `{ id, title, removed }`
- 验收：`cargo test -p host-core memory --locked` 全绿；新增一条工具路由用例

## T5 交付验证

- 落点：无代码改动
- 验收：
  - `cargo test -p host-core memory --locked` 全绿
  - `cargo clippy -p host-core --all-targets` 对 `memory.rs` 无警告
  - 用真实数据演练一次：取 3 条记忆 → 合并 → 确认保留项 `id` 与 `created_at` 未变、其余已删

## 不做

- 不识别语义相似度，不自动合并
- 不改 `memory.save` / `delete` / `list` / `search`
- 不改数据库 schema，不做迁移

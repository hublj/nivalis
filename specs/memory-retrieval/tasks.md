# 记忆检索插入 任务清单

状态：待批准
日期：2026-12-06
设计：[design.md](./design.md)

依赖顺序自上而下，禁止倒置并行。每条以"一次能验证完"为界。

## T1 分词替换（R2）

**改**：`crates/host-core/src/memory.rs` — `search_tokens`
CJK 连续段只出相邻 bigram（单字段出单字），非 CJK 词保留整词。删除"整段中文当一个 token"的行为。

**验收**：新增单测 `cjk_tokens_are_bigrams_not_whole_runs`，断言 `tokens("数据库迁移")` 含 `数据/据库/库迁/迁移` 且不含 `数据库迁移`。
**命令**：`cargo test -p host-core memory --locked`
**预期**：新增用例通过；`stopword_only_queries_return_nothing` 仍通过。

## T2 停用词精确裁剪（R2）

**改**：`memory.rs` — `STOP_TOKENS`
删除有信息量的词：需要/应该/现在/已经/知道/记得/觉得/问题/东西/事情/告诉/帮我/请问。
保留全部疑问词：什么/怎么/怎样/如何/为什么/可以/能否/是否。

**验收**：`stopword_only_queries_return_nothing` **一行不改**仍通过。
**命令**：同上
**预期**：0 failed。

## T3 精度门（R2）

**新增**：`fn strong_match(matched: &[String]) -> bool`
规则：命中 ≥2 个 term，或存在长度 ≥3 的 term（整词而非碎片），或 query 本身只产出 1 个 term（短查询放行）。
**改**：`search_memories` 在计入 `scored` 前调用；新增常量 `SEARCH_MATCH_GATE: usize = 2`。

**验收**：新增单测 `single_fragment_match_is_rejected`、`two_term_match_passes`、`short_query_passes_gate`。
**命令**：同上
**预期**：3 个新用例通过。

## T4 地板与参数标定（R2）

**改**：`SEARCH_RELATIVE_FLOOR` 0.45 → 标定值。
**方法**：脚本读 `~/.xueer/pi.sqlite`（只读），用 50-100 条真实发言网格搜索 `floor ∈ {0.25,0.30,0.35,0.40}` × `gate ∈ {1,2,3}`，取准确率最高、零命中最低。
**验收**：标定结果写入 `design.md` 的参数段；同批语料零命中数不高于 3/15。
**命令**：`python $PI_SCRATCH_DIR/bm25_eval2.py`（脚本在仓库外）
**预期**：输出零命中统计。

## T5 上下文检索词（R1）

**新增**：`packages/agent-runtime/src/memory-query.ts`
`buildRetrievalQuery(messages, current, window=2)` + `stripRecallBlocks(text)`。
**改**：`runtime.ts:9914` 用其替换 `input.text`。

**验收**：新增 `memory-query.test.ts` — 三轮对话第 3 轮为"继续"，query 含第 1 轮关键词；`<memory-recall>` 块被剥离。
**命令**：`npx vitest run packages/agent-runtime/src/memory-query.test.ts`
**预期**：全 passed。

## T6 窗口去重（R4）

**改**：`packages/agent-runtime/src/memory-injection.ts`
`selectUnseenMemoryLines(lines, recentUserTexts: readonly string[])`，只比对最近 N 条用户消息。
**改**：`runtime.ts` 调用点传入最近 2 条用户消息文本（已剥离回执块）。

**验收**：`memory-injection.test.ts` 4 个用例按新签名更新；新增 `repeats_after_window` — 连续 4 轮命中同一记忆，第 1、3 轮注入。
**命令**：`npx vitest run packages/agent-runtime/src/memory-injection.test.ts`
**预期**：5 passed。

## T7 预算（R5）

**新增**：`packages/agent-runtime/src/memory-recall-budget.ts`
`applyRecallBudget(candidates, 2400)` → `{ selected, omitted }`。
**改**：`runtime.ts` 注入前调用。

**验收**：新增 `memory-recall-budget.test.ts` — 8 条 6000 字符 → 输出 ≤2400，`omitted>0`；空数组 → `{selected:[],omitted:0}`。
**命令**：`npx vitest run packages/agent-runtime/src/memory-recall-budget.test.ts`
**预期**：全 passed。

## T8 回执（R9、R12）

**改**：`retrieval-memory-prompt.ts` 增加可选 `receipt` 参数，输出 `<memory-recall hits="N" omitted="M">`。
**改**：`runtime.ts` 组装完成后从**实际 content** 反读 hits，与命中数比较，记录 `hits/carried/reason`。

**验收**：`retrieval-memory-prompt.test.ts` 现有 2 个用例不改仍通过（receipt 缺省时行为不变）；新增用例断言标记格式与 `carried<hits` 的 reason。
**命令**：`npx vitest run packages/agent-runtime/src/retrieval-memory-prompt.test.ts`
**预期**：4 passed。

## T9 面板显示（R10、R11、R13）

**改**：`PayloadSignature` 新增可选 `memoryReceipt`；`context-view.ts` 不再只在数量变化时生成 memory 项。
**改**：`ContextPayloadPanel.tsx` 渲染 `命中 N · 携带 M`，无命中显示"本轮无命中"。

**验收**：新增 context-view 单测 — 两轮命中数相同，第二轮仍产生 memory 项。
**命令**：`npx vitest run`（相关文件）+ `pnpm --filter @xueer/desktop typecheck`
**预期**：typecheck 通过，面板实测显示新文案。

## T10 缓存前缀校验（R3）

**验收**：改造前后对同一会话首个请求的 system prompt 取 SHA-256，两者相同。
**命令**：`git stash && <取基线> && git stash pop && <取改造后> && diff`
**预期**：哈希一致。

## 顺序与依赖

```text
T1 → T2 → T3 → T4          （Rust 侧，逐个跑测试）
T5 → T6 → T7 → T8          （TS 侧，逐个跑测试）
T9                          （跨包，最后）
T10                         （全量校验）
```

T1-T4 与 T5-T8 之间无数据依赖，但按风险从低到高串行执行，不并行改动。

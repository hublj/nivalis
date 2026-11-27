# Human acceptance before merge

> Status: policy. Enforced by `AGENTS.md` §5 (fixed delivery order, steps
> 10–11) and mirrored in `CLAUDE.md`.

## Why this exists

Automated tests prove only what the agent thought to test. They cannot prove
that a real window renders, that a real provider key works, that a real
balance decrements, or that the product survives a power cut. Only the owner
can.

A merge is effectively irreversible: it lands in history, in the release
lane, and in what users receive. So the merge decision belongs to the owner,
not to the agent and not to a green test run.

## The chain

1. **Branch.** Never work on `main` or in the primary checkout.
   One request = one branch + one dedicated worktree, created from current
   `origin/main`.
2. **Write in small steps, and commit each step.** Draft commits are allowed
   and encouraged; they are the power-cut safety net. A feature that exists
   only in an uncommitted worktree is one outage away from being lost.
3. **Agent self-test.** Static checks, unit tests, integration tests, plus the
   development-build manual pass described below.
4. **Hand over.** Start the development build for the owner and state exactly
   what to open, what to click, and what "correct" looks like.
5. **Owner acceptance on the real machine.**
6. **Owner says merge.** Only an explicit merge instruction from the owner
   authorizes the merge.
7. **Merge, then build, then archive.** Packaging and release artifacts follow
   the merge, not before.

## Agent self-test includes the development build

For any change with a user-visible surface, the agent launches the Desktop app
from the task worktree and clicks through the changed surface before handing
over:

- start the development build from the task worktree, not from a stale
  packaged installer;
- exercise the changed path the way a user would, including the failure and
  empty states that matter;
- record what was opened, what was clicked, and what was observed in the
  delivery report.

This pass is agent self-test. It does not replace owner acceptance and it does
not authorize the merge.

For changes with no user-visible surface (pure internal refactor, docs, tests,
build scripts), skip it. Do not start a Desktop instance merely because the
diff touches UI-shaped files.

## Owner acceptance is a gate, not a formality

Not consent:

- a green test suite
- a clean diff review
- silence
- an approving reaction or a "looks fine"
- the owner having asked for the feature earlier

Consent:

- an explicit instruction to merge, in the current conversation.

If the owner cannot test right now, the branch stays open. Never merge "to
unblock" or "because it is obviously correct".

## Recovery after an unplanned stop

Power loss, crash, or a forced restart mid-task:

1. Run `git status --short` and `git log --oneline -5` in the task worktree.
2. If the worktree still exists, the committed steps are recoverable; the
   uncommitted ones are gone. Re-derive them from the task description; do not
   guess silently.
3. If the worktree is gone, recreate it from the branch and confirm the last
   committed step matches the delivery report.
4. Never restart a task from a clean `main` without checking whether the
   previous branch still holds work worth keeping.

## Boundaries

- This document governs the merge decision and the human gate.
- It does not relax §3 (preserve existing behavior), §4 (architecture),
  §11 (security), or §12 (testing minimum bar).
- It does not authorize merging unreviewed or failing work. A merge
  instruction does not waive failing gates.

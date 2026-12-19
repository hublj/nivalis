# ADR 0353: Every Feature Must Remain Removable

- Status: Accepted (1.10.0)
- Date: 2026-12-06
- Related: ADR 0352, ADR 0005, ADR 0237, ADR 0323, ADR 0324, `OUR-CHANGES.md`

## Context

This product is developed and maintained by one owner, in a single repository,
on top of a code base that was not written for him. Features get added regularly
and shipped through many version lines.

The working assumption is: **any feature may have to disappear.** Not because the
design was wrong, but because the owner may simply decide the feature is not
worth carrying. Cost, complexity, maintenance weight, or a change of mind.

A feature that cannot be removed is not a feature in this product, it is a
liability that accumulates.

This record makes removability a first-class design requirement rather than an
afterthought. It is the counterpart of ADR 0352: 0352 protects a piece of
architecture that must not move; this one constrains everything that gets added
around it.

The practice already exists in the repository. Session title generation was
moved into a standalone plugin (ADR 0323), composer prompt enhancement was moved
into an optional plugin (ADR 0324), session orchestration was kept in an
official plugin (ADR 0237), and the plugin system itself is ADR 0005. This
record does not propose a new mechanism. It records the standing rule those
changes were made under.

## Decision

### 1. New logic lives in its own files

A new feature ships as new files or a new directory. It does not spread across
the files it touches. The existing files show the seam, they do not carry the
logic.

### 2. Coupling has exactly one point

The feature's attachment to the rest of the system is concentrated in a single
registration point: one line, one slot, one adapter. Multi-point coupling is a
design smell and is rejected at review, not tolerated and refactored later.

### 3. Removal is bounded to three steps

The unplug procedure must be writable in at most three steps. If it cannot be
written that short, the coupling is too high and the design goes back.

### 4. The unplug test is part of delivery

Before a feature is accepted, it must be demonstrated that all three hold:

1. with the module removed entirely, the application still starts;
2. the remaining features behave as before;
3. every call site that referenced the feature has a default degradation or an
   empty implementation, and does not throw an uncaught exception.

Delivery includes the unplug steps: which files are deleted, which lines are
removed, and how to verify the original state is restored. The owner reads this
without reading code.

### 5. Cost of a new feature is capped

Adding one feature may modify at most **one** existing file, and that file must
be the registration point. More than one requires an explicit justification per
file. More than three returns the design.

The target shape is: new directory + one registration line.

### 6. Feature modules do not depend on each other

Dependency is star-shaped. A feature talks to the kernel layer, never to a
sibling feature. Inter-feature communication goes through the registry, event
channel or service interface the kernel provides.

Direction is one-way: features depend on the kernel, the kernel never depends
on a feature.

Review check: search a feature's import statements for the name of a sibling
feature. A hit is a violation and the change does not land.

### 7. The kernel does not change to admit a feature

If wiring a feature in requires modifying the kernel, the kernel's interface is
insufficient. Extend the interface first; do not route around it from the
feature side.

### 8. Extension points before branches

If a feature needs a branch in a condition that several other features also
touch, the abstraction is in the wrong place. Extract the extension point first,
then implement the feature.

Piling boolean switches onto a shared path is rejected. A new feature must not
lengthen or complicate the call path of an existing one.

## Consequences

- Reviewing a change now has a standing question: *how would this be removed?*
  An answer that takes more than three steps is a finding, not a footnote.
- The next similar feature is a test case. If adding the next one means editing
  this one, the extension point was placed wrong. Both answers — "add" for the
  next feature, and "no changes here" — must hold.
- Refactoring is justified when the same rule would be duplicated in more than
  one place, not when a second implementation of the same idea exists.
- `OUR-CHANGES.md` remains the ledger of what the owner's own changes touch,
  and is where an unplug procedure belongs when the feature is not a plugin.

## Alternatives

- **Decide removability when the feature is actually dropped:** rejected. By then
  the coupling is already spread across many files, and the removal cost is what
  it is. The cost is only controllable at the moment of adding.
- **Require every feature to be a full plugin:** rejected. Not every feature is
  worth the plugin boundary, and forcing the boundary creates ceremony that
  discourages small, well-contained changes. The requirement is removability,
  not packaging.
- **Track removability in a separate audit document:** rejected. A document that
  must be kept in sync with the code drifts. The requirement sits in this ADR and
  is checked at delivery.

# Surfaces draw Pending Proposals from query-core mutation variables

When a comment saved on blur, the Mark Popup showed the old comment for one frame after the editor closed, because surfaces drew only the confirmed record while a write was pending, and each surface had its own workaround for that gap. Now each Annotation write that changes a field runs as a `@tanstack/query-core` mutation scoped to its Annotation, and its variables are the write's **Pending Proposal**. The list that surfaces draw is the confirmed list with the pending proposals over it, and everything that decides a write (versions, Write Conflicts, the tag merge, History Steps) reads the confirmed list alone. This is TanStack's "optimistic updates via the UI" pattern, on [root ADR 0060](../../../../docs/adr/0060-held-reads-are-realized-on-tanstack-query-core.md).

## Considered Options

- **Write the proposal into the query cache and roll it back on failure** (TanStack's "via the cache" pattern): the cache feeds versions, conflicts, the tag merge and History Steps, which must see only confirmed values, and concurrent writes need rollback bookkeeping that scoped mutation variables make unnecessary.
- **A proposal map beside the query cache**: query-core already holds each write's variables, status, order and settlement.
- **One more exception for each surface**: each new field needs its own fix, and surfaces disagree about what is saved.

## Consequences

- The query-client service pins Query Core's focus to true. A mutation that waits in a scope starts only while Query Core counts the window as focused, and a minimised or covered window reports hidden, so a queued write would wait until the researcher returns to the window.

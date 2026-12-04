# Held Reads serve the old answer until a fresh read replaces it

Citation surfaces depend on asynchronous derived values: Document Citation Text, bibliography renders, and Citation Lookup answers. Representing whether an answer exists, whether it is fresh, and whether a replacement read is running through separate local state machines caused surfaces to replace useful answers with pending or failure states during revalidation.

These values use **Held Reads**, realized on TanStack Query Core ([ADR 0060](0060-held-reads-are-realized-on-tanstack-query-core.md)). A Held Read keeps the last successful value available while a fresh read replaces it. Pending is the absence of a Held Read. After a failed first read, the next read starts one replacement and all concurrent readers join it. Invalidation marks a settled value stale and keeps it available; the next read starts one replacement and all concurrent readers join it. Failure cooldowns, cancellation of superseded reads, and time-based retention follow [ADR 0060](0060-held-reads-are-realized-on-tanstack-query-core.md).

## Consequences

- Citation surfaces keep their old answer during revalidation and failure. They show pending only before the first successful answer.
- All held values use the same changed, settled, and invalidated event contract. A changed event means the value differs. A settled event also reports equal and failed reads, and carries the resulting Held Read or `null` while a failed first read stays pending.
- A value owner can define semantic equality. An equal fresh value keeps the old identity while settlement still wakes state-only consumers.

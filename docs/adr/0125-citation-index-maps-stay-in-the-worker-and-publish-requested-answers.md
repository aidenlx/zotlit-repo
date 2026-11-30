# Citation Index maps stay in the worker and publish requested answers

The Citation Index runs inside the shared ZoteroReads worker ([ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md)) and keeps full-library citation maps in that worker. The renderer never builds or compares full-library maps; callers submit only the Citation Keys, Indexed Keys, and annotation keys needed for one operation and receive ordinary data from one published resolution revision.

## Decision

- **Worker-owned maps, request-scoped replies.** Full-library map construction and semantic comparison run in the worker. Equal rebuilds keep the same resolution revision, so publication needs no renderer-side comparison. The worker retains the published maps and at most one unpublished candidate, with cancellation checks during construction and comparison.
- **View-owned observations in the renderer.** Each document operation collects its input keys before the batch read and uses the returned answer for grouping, ambiguity, and reverse spelling. Editor and graph render hooks stay synchronous by reading a view-owned answer delivered asynchronously as a TanStack Query Core observation ([ADR 0060](0060-held-reads-are-realized-on-tanstack-query-core.md)): earlier answers stay visible while a changed request loads, and an unobserved request expires after five minutes. Document Citation Text holds its answer only while the document is open in a workspace leaf.
- **Generations and missing-key semantics.** Request and source generations prevent late replies from overwriting a newer view. Fresh reads wait for a successful current rebuild, while views keep their previous complete answers during refresh or failure. An unavailable read stays distinct from a successfully missing key: ambiguous citekeys return all candidates in canonical library order then ascending item ID, bare item keys stay library-local, a covered Item without a native citekey returns `null`, and the held helper reserves `undefined` for pending.

## Considered Options

- **Dedicated citation worker beside ZoteroReads** (former ADR 0072): we isolated citation reads in a second worker with its own SQLite connection and ~18 MiB heap, and dropped it in [ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md) once bounded page scans kept shared-worker query gaps within budget without paying for a second connection and read clone.
- **Shipping full-library citation maps to the renderer**: profiling 100,000 items showed 25.7–27.5 ms of map construction plus 8.8–11.0 ms of semantic comparison on the main thread per refresh (37.7 ms timer gap). Keeping full maps in the worker dropped continuous renderer timer gaps to 4.2 ms p99 and 7.8 ms max with zero long tasks.

## Consequences

- Callers receive plain data instead of remote Snapshot leases, so view lifetimes never pin old full-library maps.
- A direct read of an uncovered key is a caller error; held-read helpers return their pending sentinel instead.

# Item Query shares execution between collection and incremental delivery

`@zotlit/item-query` is a deep module: `collectQuery` gives a complete Query Result and `consumeQuery` delivers the same rows in chunks to a consumer, and both run one execution path that hides parsing, validation, planning, candidate narrowing, hydration, evaluation, sorting, projection, cancellation and truncation. A Query Dataset descriptor carries every fact that differs between the Items, Attachments and Annotations datasets, so the planner, the diagnoser, the schema description and the Obsidian adapter branch on no dataset flag, and `@zotlit/db` owns every SQL statement. The adapter runs queries in the ZoteroReads Web Worker ([ADR 0068](0068-the-zotero-database-runs-in-a-web-worker-behind-zoteroreads.md)), because cooperative scheduling cannot bound the garbage-collection pauses of the renderer, and a large result that crosses to the renderer as one value can block the interface; answers cross as encoded chunks ([ADR 0121](0121-the-window-delivers-a-zotlit-query-answer.md)).

## Consequences

- Every sort runs in memory, so the public sort contract does not depend on SQL ordering.
- A candidate set from SQLite only narrows the records to check: it must include every record that can match, and the evaluator decides the result. A change of tuning changes the work and the plan, not the Query Result.

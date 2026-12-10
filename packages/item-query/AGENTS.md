# @zotlit/item-query

## Effect

- The engine has no pause calls. Put each SQL statement and each in-memory chunk in one Effect; `ItemQueryScheduler` (`src/scheduler.ts`) ends a slice. Keep a page or a chunk in the Effect that reads it, so a limited query holds `limit + 1` rows, one page, and one hydrate chunk at most. Effect's default scheduler blocks the Obsidian window.
- Failures: `ItemQueryError` for an invalid request, the tagged errors of `@zotlit/db/item-query` for the database (`ItemQueryLayoutError` for a layout the readers cannot read, `ItemQueryDatabaseError` for a failed statement), interruption for cancellation, a defect for an implementation failure.

## Where things go

- A field: one entry in the registry of `src/fields.ts`.
- The Search Terms of a field: its entry in the tables of `src/field-search-terms.ts`, which only lists that offer fields read. Give a new field its words there; keep them out of the registry, the planner, and the Query Schema.
- A size or a plan switch of the engine: `ItemQueryTuning` in `src/tuning.ts` (cap ratio, Relation List and Parent Record page budget, scan page size, hydrate chunk size, merge step size, force-scan), read once for each query.
- The matches a query keeps: `src/matches.ts`. A limited query keeps `limit + 1` rows; an unlimited query keeps one sorted run for each chunk and merges the runs in steps of one Effect each. A match (`Match` in `src/execution.ts`) has one shape for every query: the scan row, the sort keys, and the Library as its index in `libraries` of the request. An unlimited query holds every match, so keep a match to these three.
- A function, a method, or a property of the Filter Expression language: one entry in `src/filter-functions.ts`.
- Types for an editor: `subexpressionTypes` in `src/subexpression-types.ts`, exported for the expression editors. It reads `planSubexpression` (`src/filter-plan.ts`, on each `QueryDataset`), which plans the whole text once, from the parser's partial tree with the member being typed at the span dropped, and reads the type the validator gives the node at that span inside its list method's scope, so an editor's member list and Signature Hint agree with validation. Which names take a bare form or a dot is the grammar's answer, `isIdentifierName` and `isMemberName` from `@zotlit/filter-expression`. A custom field is no member: it is read by bracket access.
- Filter execution: `src/filter-evaluate.ts` over the values of `src/filter-values.ts`. The evaluator is the authority for every match. Missing data gives null. A value that one Item cannot compute gives an Error Value (`src/filter-error.ts`): a typed fact whose message `renderEvaluationFault` renders. The Error Value sentences live in `src/filter-error.ts`, a module without value imports: `toString()` of an Error Value renders its message, and `src/diagnose.ts` reads the value modules, so it imports the shared sentences from there (`operandMessage`, `typeNoun`). A new failure site gives a code of `EvaluationFault`.
- Formulas: `planFormulas` in `src/formulas.ts` is the Formula planner. `planRequest` asks it and holds no Formula logic.
- A database read: a reader in `packages/db/src/item-query/`.
- The text of a Projection Path value, from its JSON form: `valueText` in `src/value-text.ts`. The Query View's cells, copy and CSV export and the CLI's CSV and TSV exports all read it, so each writes the same text for the same value. The view's labels, an Item Type's name and a Display Name, stay in the view; the CLI writes the names the query uses.

## Obsidian adapter

The adapter belongs to `@zotlit/query-views`. When changing Query Job transport, cancellation or file publication, read its [adapter reference](../query-views/README.md). Engine operations remain host-free.

## Tests

- The seam is the package interface, run through the real readers on the scenario database (`@zotlit/db-testing/scenario`). Assert the public Query Result or the typed failure.
- Statements and pauses come from two observer services with no-op defaults: `ItemQueryStatementObserver` of `@zotlit/db/item-query` and `ItemQuerySliceObserver` of `src/scheduler.ts`. A test or a measurement provides them; the engine and the scheduler take no option for them.
- The responsiveness invariants (`src/invariants.test.ts`) run on the bulk Library of `@zotlit/db-testing/scenario` with the production tuning: the Items one statement reads, a pause between two chunks, the rows a limited query projects, and no statement after a cancel request. Add each new plan path to `PLAN_PATHS` there; an entry with `libraries` runs on several Libraries. The row bound covers every reader a run records: build the reader set from the events, never from a hand-written list. Count with the two observers; read no wall time. Each bulk copy is seeded on first use and runs one query before any test reads it, so the layout statements of the first read are outside every recorded run.
- The rows a limited query retains (`src/retention.test.ts`) are counted with `WeakRef` and a forced collection. Keep that test in its own file: the file turns off V8's optimizing compilers, because a compilation job holds the closure of a page until the job ends, and that time depends on the load of the machine.
- The parity suite (`src/parity.test.ts`) runs every query of `SCENARIO_QUERIES` (`src/__fixtures__/scenario-queries.ts`) with each plan and chunk size and compares the complete Query Result, or the typed failure, with the forced scan. Add each new scenario query, leaf, and function to that list: a filter in `FILTERS`, a full request in `REQUESTS`. The forced scan is production code, so give each new filter its Indexed Keys, worked out from the seed, in `FILTER_MATCHES`; a query with `matches` also asserts that set.
- The suite also generates filter combinations from `GENERATED_FILTER_PARTS`. Add the parts of each new leaf. When a generated query fails, add the entry that the failure message prints to `NAMED_CASES`, then correct the engine.
- The Formula fault policy runs on generated requests (`src/formula-faults.test.ts`, fixed seed `GENERATED_SEED`): an oracle that does not call the Formula planner gives the Formula Diagnostics under `"leave-out"` and the first root fault under `"fail"`. Add each new Formula fault to its generator and oracle. When a generated request fails, add the request that the failure message prints to `src/formulas.test.ts` as a named case, then correct the engine.

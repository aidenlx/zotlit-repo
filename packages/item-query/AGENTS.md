# @zotlit/item-query

## Effect

- Put each SQL statement and each in-memory chunk in one Effect; `ItemQueryScheduler` (`src/scheduler.ts`) ends a slice. Keep a page or a chunk in the Effect that reads it, so a limited query holds `limit + 1` rows, one page, and one hydrate chunk at most. Effect's default scheduler blocks the Obsidian window.
- Failures: interruption for cancellation, a defect for an implementation failure.

## Where things go

- A field: one entry in the registry of `src/fields.ts`.
- The Search Terms of a field: its entry in the tables of `src/field-search-terms.ts`, which only lists that offer fields read; keep them out of the registry, the planner, and the Query Schema.
- A size or a plan switch of the engine: `ItemQueryTuning` in `src/tuning.ts`, read once for each query.
- The matches a query keeps: `src/matches.ts`. A match (`Match` in `src/execution.ts`) has one shape for every query: the scan row, the sort keys, and the Library as its index in `libraries` of the request. An unlimited query holds every match, so keep a match to these three.
- A function, a method, or a property of the Filter Expression language: one entry in `src/filter-functions.ts`.
- Types for an editor: `subexpressionTypes` in `src/subexpression-types.ts`, exported for the expression editors. It reads `planSubexpression` (`src/filter-plan.ts`), so an editor's member list and Signature Hint agree with validation. Which names take a bare form or a dot is the grammar's answer, `isIdentifierName` and `isMemberName` from `@zotlit/filter-expression`. A custom field is no member: it is read by bracket access.
- The stop of a query: `ItemQueryStop` of `src/query-stop.ts`, which each host sets, makes one `QueryStop` at the start of each query. The evaluator charges its work units to it, and the readers run its `afterStatement` after each SQL statement (`ItemQueryAfterStatement` of `@zotlit/db/item-query`). When it stops the query, `consumeQuery` fails with `ItemQueryTimeLimit`. `deadlineStop` stops at a deadline of the wall clock. The object of `apps/cloud-replica` reads no clock, because on Cloudflare its clock does not move with the work: it waits for a timer of 0 ms after a count of statements, stops there when its caller cancelled the query, and stops the evaluator with a count of work units.
- The work units: `src/work-budget.ts`. The evaluator charges each step and value. Each function, method and comparison charges the characters that it reads or writes and the elements that it visits, so that no unit takes more CPU time than `WORK_UNIT_NS`. The patch `patches/re2js@2.10.0.patch` charges the steps of the re2js engines in batches through `meteredSearches` of `src/linear-regexp.ts`, so that a split or a replace stops in the call. Each member of the language has a load in `src/__fixtures__/work-cases.ts`: `pnpm --filter @zotlit/item-query bench` measures the CPU time of a unit for each load, and `src/work-budget.test.ts` fails when a member has no load or when a load charges fewer units than its `units`. Give a new member a load, and set its `units` from the bench.
- Filter execution: `src/filter-evaluate.ts` over the values of `src/filter-values.ts`. The evaluator is the authority for every match. Missing data gives null. A value that one Item cannot compute gives an Error Value (`src/filter-error.ts`): a typed fact whose message `renderEvaluationFault` renders. The Error Value sentences live in `src/filter-error.ts`. A new failure site gives a code of `EvaluationFault`.
- Formulas: `planFormulas` in `src/formulas.ts` is the Formula planner. `planRequest` asks it and holds no Formula logic.
- The text of a Projection Path value, from its JSON form: `valueText` in `src/value-text.ts`. The Query View's cells, copy and CSV export and the CLI's CSV and TSV exports all read it, so each writes the same text for the same value. The view's labels, an Item Type's name and a Display Name, stay in the view; the CLI writes the names the query uses.

## Obsidian adapter

The adapter belongs to `@zotlit/query-views`. When changing Query Job transport, cancellation or file publication, read its [adapter reference](../query-views/README.md).

## Tests

- The seam is the package interface, run through the real readers on the scenario database (`@zotlit/db-testing/scenario`). Assert the public Query Result or the typed failure.
- Statements and pauses come from two observer services with no-op defaults: `ItemQueryStatementObserver` of `@zotlit/db/item-query` and `ItemQuerySliceObserver` of `src/scheduler.ts`. A test or a measurement provides them; the engine and the scheduler take no option for them.
- Add each new plan path to `PLAN_PATHS` in `src/invariants.test.ts`. The row bound covers every reader a run records: build the reader set from the events, never from a hand-written list. Each bulk copy is seeded on first use and runs one query before any test reads it, so the layout statements of the first read are outside every recorded run.
- Keep `src/retention.test.ts` in its own file: the file turns off V8's optimizing compilers, because a compilation job holds the closure of a page until the job ends, and that time depends on the load of the machine.
- The parity suite (`src/parity.test.ts`) runs every query of `SCENARIO_QUERIES` (`src/__fixtures__/scenario-queries.ts`) with each plan and chunk size and compares the complete Query Result, or the typed failure, with the forced scan. Add each new scenario query to that list: a filter in `FILTERS`, a full request in `REQUESTS`. Add a scenario query for each new method or property, also when another value type already has that name. The forced scan is production code, so work out the Indexed Keys of each new filter from the seed for `FILTER_MATCHES`; a query with `matches` also asserts that set.
- The suite also generates filter combinations from `GENERATED_FILTER_PARTS`. Add the parts of each new leaf. When a generated query fails, add the entry that the failure message prints to `NAMED_CASES`, then correct the engine.
- The Formula fault policy runs on generated requests (`src/formula-faults.test.ts`, fixed seed `GENERATED_SEED`): an oracle that does not call the Formula planner gives the Formula Diagnostics under `"leave-out"` and the first root fault under `"fail"`. Add each new Formula fault to its generator and oracle. When a generated request fails, add the request that the failure message prints to `src/formulas.test.ts` as a named case, then correct the engine.

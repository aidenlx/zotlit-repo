# @zotlit/item-query

## Effect

- The engine has no pause calls. Put each SQL statement and each in-memory chunk in one Effect; `ItemQueryScheduler` (`src/scheduler.ts`) ends a slice. Keep a page or a chunk in the Effect that reads it, so a limited query holds `limit + 1` rows, one page, and one hydrate chunk at most. Effect's default scheduler blocks the Obsidian window.

## Where things go

- A field: one entry in the registry of `src/fields.ts`.
- The Search Terms of a field: its entry in the tables of `src/field-search-terms.ts`, which only lists that offer fields read. Give a new field its words there; keep them out of the registry, the planner, and the Query Schema.
- A size or a plan switch of the engine: `ItemQueryTuning` in `src/tuning.ts` (cap ratio, Relation List and Parent Record page budget, scan page size, hydrate chunk size, merge step size, force-scan), read once for each query.
- A function, a method, or a property of the Filter Expression language: one entry in `src/filter-functions.ts`.
- A database read: a reader in `packages/db/src/item-query/`.

## Tests

- The seam is the package interface, run through the real readers on the scenario database (`@zotlit/db-testing/scenario`). Assert the public Query Result or the typed failure.
- The responsiveness invariants (`src/invariants.test.ts`) run on the bulk Library of `@zotlit/db-testing/scenario` with the production tuning: the Items one statement reads, a pause between two chunks, the rows a limited query projects, and no statement after a cancel request. Add each new plan path to `PLAN_PATHS` there; an entry with `libraries` runs on several Libraries.
- The rows a limited query retains (`src/retention.test.ts`) are counted with `WeakRef` and a forced collection. Keep that test in its own file: the file turns off V8's optimizing compilers, because a compilation job holds the closure of a page until the job ends, and that time depends on the load of the machine.
- The parity suite (`src/parity.test.ts`) runs every query of `SCENARIO_QUERIES` (`src/__fixtures__/scenario-queries.ts`) with each plan and chunk size and compares the complete Query Result, or the typed failure, with the forced scan. Add each new scenario query, leaf, and function to that list: a filter in `FILTERS`, a full request in `REQUESTS`. The forced scan is production code, so give each new filter its Indexed Keys, worked out from the seed, in `FILTER_MATCHES`; a query with `matches` also asserts that set.
- The suite also generates filter combinations from `GENERATED_FILTER_PARTS`. Add the parts of each new leaf. When a generated query fails, add the entry that the failure message prints to `NAMED_CASES`, then correct the engine.
- The Formula fault policy runs on generated requests (`src/formula-faults.test.ts`, fixed seed `GENERATED_SEED`): an oracle that does not call the Formula planner gives the Formula Diagnostics under `"leave-out"` and the first root fault under `"fail"`. Add each new Formula fault to its generator and oracle. When a generated request fails, add the request that the failure message prints to `src/formulas.test.ts` as a named case, then correct the engine.

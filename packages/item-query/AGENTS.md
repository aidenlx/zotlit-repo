# @zotlit/item-query

## Where things go

- A field: the registry of `src/fields.ts`. Its Search Terms: `src/field-search-terms.ts`.
- A size or a plan switch of the engine: `ItemQueryTuning` in `src/tuning.ts`.
- The matches a query keeps: `src/matches.ts`; one match: `Match` in `src/execution.ts`.
- The slices of a query: `ItemQueryScheduler` in `src/scheduler.ts`.
- A function, a method, or a property of the Filter Expression language: `src/filter-functions.ts`.
- Types for an editor: `subexpressionTypes` in `src/subexpression-types.ts`, over `planSubexpression` (`src/filter-plan.ts`).
- The stop of a query: `ItemQueryStop` in `src/query-stop.ts`. Its work units: `src/work-budget.ts`.
- Filter execution: `src/filter-evaluate.ts` over the values of `src/filter-values.ts`; Error Values: `src/filter-error.ts`.
- Formulas: `planFormulas` in `src/formulas.ts`.
- The text of a Projection Path value: `valueText` in `src/value-text.ts`.
- The Obsidian adapter: `@zotlit/query-views` ([adapter reference](../query-views/README.md)).

## Commands

- **Cost of a registry loop.** `node --import ./packages/config/sql-register.ts apps/cloud-replica/scripts/cost-search.ts --host node --out .scratch/node.json`, and the same with `--host workerd --out .scratch/workerd.json`, test the growth and the time per charged unit with the installed rates. The input shapes are in `src/__fixtures__/cost-search.ts`.
- **Minimum units of a member.** `pnpm --filter @zotlit/item-query bench src/work-units.bench.ts` sets them from the loads in `src/__fixtures__/work-cases.ts`.
- **Rate sweep.** Run `node apps/cloud-replica/scripts/rate-sweep.ts --out "$PWD/.scratch/workerd.json"`, then `ZOTLIT_RATE_SWEEP="$PWD/.scratch/workerd.json" ZOTLIT_RATE_SWEEP_WRITE=1 pnpm --filter @zotlit/item-query bench src/work-units.bench.ts -t sweeps`. This writes `src/text-rates.json` and `src/__fixtures__/text-measurements.json`. Omit `ZOTLIT_RATE_SWEEP_WRITE` to check the installed rates.

## Tests

- The scenario database (`@zotlit/db-testing/scenario`) runs the package interface over the real readers.
- `src/invariants.test.ts`: the row bound of each plan path in `PLAN_PATHS`.
- `src/parity.test.ts`: each query of `src/__fixtures__/scenario-queries.ts`, and combinations of `GENERATED_FILTER_PARTS`, against the forced scan.
- `src/formula-faults.test.ts`: the Formula fault policy on generated requests, against an oracle.

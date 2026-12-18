# Template contract artifacts generate from the TS types through the TypeScript 7.1 API

The `zt` template contract was described in three places — the hand-written TS
types in `packages/db/src/lib/context/`, the hand-maintained docs reference
tables, and (planned) the Template Workbench's JSON Schema — and they already
disagreed (`zt.citation` documented but untyped; the annotation `type` enum
closed in docs, open in code). We decided the TS types plus their JSDoc are the
single source of truth: an extractor emits a committed contract IR, and
emitters generate the JSON Schema (per-item-type branches from
`zotero-schema/schema.json`), the docs reference page, and the artifacts the
Workbench CLI serves. A CI check verifies regeneration is clean, so the copies
cannot drift.

The extractor reads the types with the repo's own TypeScript, through the
TypeScript 7.1 API (`typescript/sync`). TypeScript 7.1 ships a stable API, so
the extractor needs no second compiler. It opens `packages/db/tsconfig.lib.json`
as a project, so it reads the same program that `tsc` checks. The first
extractor used ts-morph and the TypeScript 6.0 that ts-morph vendors, because
TypeScript 7.0 had no API. ts-morph and that copy of TypeScript 6.0 are gone.

TypeScript 7 sorts the members of a union by its own key, not in source order.
Where a member, alias or helper has a written type, the extractor lists the
union as the source writes it. It follows unions, intersections and
parentheses; aliases, local or imported, with their type arguments put in place
(`Exclude`, `Extract` and `NonNullable` keep the order of their first
argument); `keyof X` and `X[keyof X]` in the property order of `X`, with a
property's own written type; the element of `T[]`, `readonly T[]` and
`Array<T>`; and the return type of a helper. Any other union keeps the order of
the compiler, and a change in that order shows as a regeneration diff.

## Considered options

- **ts-json-schema-generator (schema-as-IR)** — maintained and capable, but a
  JSON Schema cannot carry what the docs emitter needs (per-template
  availability, helper filter hints, anchors), and replacing the open item-field
  index signature is cleanest in an IR we own.
- **ts-morph on its vendored TypeScript 6.0** — the first extractor. It kept a
  second, frozen compiler beside the repo's own, and TypeScript 7.1 made it
  unnecessary.
- **valibot schema-first** — inverts the whole `packages/db` context-type layer
  for no added fidelity.
- **TypeDoc `--json`** — docs-capable, schema-hostile, version-drifting model.

## Compiler upgrades

A TypeScript upgrade can change what the extractor reads. The CI regeneration
check fails on any change to the generated files. Then fix the extractor, not
the outputs, unless the contract itself changed.

## Hand-written additions to the generated reference

The Template Contract supplies the generated reference. Two sections
also include hand-written MDX partials. The field aliases and the
imported-note frontmatter guidance live beside the generated page,
and `apps/docs/src/lib/template-contract/sections.ts` names them in the
section model. The docs build expands those references, so updating the
generated page and editing either partial are separate operations.

Render unions of string literals as their options and fail generation if an unresolved JSDoc link would reach a reader.

The HTML table adapts the Fumadocs Base UI type-table port with ordered, labelled details and prefixed names. The contract has no default or deprecated fields for this table to render.

Generated prose may include literal Markdown code spans. Validate prose so the MDX compiler does not treat a brace or angle bracket in the surrounding text as an expression or element opener. Accepted limits: each paragraph and each validated text is parsed alone, outside the table cell or list item it lands in; only inline code is exempt from the MDX opener check, so a fenced or indented code block with braces fails generation (no current doc comment has one). [Code span boundaries](https://github.com/aidenlx/zotlit-repo/issues/114)

## Shared reference model

The Template Contract page model is framework-free. MDX, React, and GFM derive their sections, rows, examples, and links from the same contract IR. The Template data generator builds the page model at generation time and commits its sections to `apps/docs/src/lib/template-contract/generated/page-model.json`; `ContractTable` reads that file for both the HTML table and the GFM edition, keeping the builder and contract IR out of the page chunk so the browser does no model work at page load (the verification gate checks the JSON with the other generated artifacts; repeating inherited rows grew the page chunk from 25.9 kB to 26.7 kB gzip). Rejected: building the model in the browser with syntax-aware parsers (adds about 35 kB gzip and parses at page load), and small hand-written scanners for code spans and Liquid markup (copies two grammars into the docs app). The section registry supplies fixed and included prose after the contract description. Its anchors preserve the handwritten page's public links. Fail generation when a reachable named type has no section.

For inherited members, the builder retargets only the `zt` root of an access to that member (in outputs and tag arguments) using the `liquidjs` tokenizer, leaving string literals, plain template text, `{% raw %}` content, and fields with a shared name prefix untouched. Accepted limit: the builder reads every example as Liquid (all 15 contract examples are Liquid, 6 of them retargeted), so an example in another template language keeps its `zt` accessor in an inherited section because Liquid reads it as plain text. [Template example retargeting](https://github.com/aidenlx/zotlit-repo/issues/115)

Retain Zotero's raw multipart date alongside its interpretation. Treat a missing month as year precision, and reduce an invalid calendar day to year-month or year. A legacy raw string remains available when the multipart pattern cannot read it. [Zotero multipart date pattern](https://github.com/zotero/utilities/blob/fbc4d6ad1c947035404db4321912ed46fb113380/date.js#L668)

Preserve the raw Extra field for interpolation and parse the first separator of a valid named line so later separators stay in its value. A language parser preserves the raw stored value and distinguishes recognised language names, canonical locale tags, and free text. Give it the language-name lookup and optional UI locale from the caller so the database layer can use it on any host.

## Extraction and schema invariants

The Template Data Export serializes the active Item or Annotation against its contract root. Serialization stops if the committed contract metadata cannot describe the data.

Export accessor formatting, inert placeholder marking and JSON-safe
serialization together so every host reads live Template Data through the
same contract. The extractor follows the root declarations into shared
types, including Annotation kinds, collection paths, dates, Extra and
tags. Keep those descriptions at their declarations as generator inputs.
[Shared Template Data API](../../packages/db/src/template-data/index.ts)

Keep the synthesized Literature Note manifest's Template Data version
in step with the Database contract version. The Template engine does
not import the Database package to read it.

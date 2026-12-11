# Provided capabilities

Take a general capability from the first source that has it:

1. The installed Effect.
2. The host platform API.
3. A library the workspace already depends on.

A reviewer flags new hand-written code that one of these sources already provides.

## Find what Effect provides

From the workspace that the diff changes, list the export groups of the installed `effect`, then search its declarations for the concept. Read the hit's `AGENTS.md` and `ai-docs/src/` topic before judging that it does not fit.

```sh
node -p "Object.keys(require('effect/package.json').exports).join(' ')"
rg -il '<concept>' "$(dirname "$(node -p "require.resolve('effect/package.json')")")/dist" --glob '*.d.ts'
```

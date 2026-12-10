---
name: arkregex
description: |
  Typed regular expressions with regex(...) from @zotlit/config/regex, which wraps arkregex. Use when
  a regex(...) call has a type error, when TypeScript reports "Type is excessively deep" on a pattern,
  or when you choose between regex(...), regex.as(...) and dynamicRegExp(...).
---

# arkregex

`regex(...)` from `@zotlit/config/regex` gives the same `RegExp` as `new RegExp()` and infers literal types for the match and its groups, so `.exec()` and `.match()` results are typed instead of `string | undefined` at every index.

```ts
import { regex } from "@zotlit/config/regex";

const semver = regex("^(\\d*)\\.(\\d*)\\.(\\d*)$");
// captures: [`${number}`, `${number}`, `${number}`]

const email = regex("^(?<name>\\w+)@(?<domain>\\w+\\.\\w+)$");
const m = email.exec(input);
if (m) m.groups.domain; // `${string}.${string}`, no cast
```

A group that the pattern does not have is a type error.

## Type errors that the message does not explain

- **The parameter type is `never`.** arkregex cannot parse a hole directly after a character class (`[...]`, `[...]*?`): wrap the hole in `(?:...)`. It also cannot parse a hole whose type is a union of templates: build one `regex(...)` for each member.
- **Type is excessively deep.** First ask whether a regular expression is the right tool: a parser, string methods, or Effect's `Schema.TemplateLiteralParser` for a fixed-shape string. When a regular expression is still right and no code reads a group, write a regex literal. Otherwise give the types by hand with `regex.as<Pattern, { captures: [...] } | { names: {...} }>("…")`.

## Imprecise types

- With the `i` flag, the groups after a hole type as `string`.
- A character range such as `[a-Z]` infers as `string`, not a union of letters.

Inferred types are imprecise but correct. For the full API and its FAQ, read `node_modules/arkregex/README.md` in `packages/config`.

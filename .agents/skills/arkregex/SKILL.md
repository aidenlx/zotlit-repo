---
name: arkregex
description: |
  Typed regular expressions with regex(...) from @zotlit/config/regex, which wraps arkregex. Use when
  a regex(...) call has a type error, when TypeScript reports "Type is excessively deep" on a pattern,
  or when you choose between regex(...), regex.as(...) and dynamicRegExp(...).
---

# arkregex

`regex(...)` from `@zotlit/config/regex` gives the same `RegExp` as `new RegExp()` and infers literal types for the match and its groups, so a `.exec()` result is typed instead of `string | undefined` at every index. `String.prototype.match` and `matchAll` still give `string | undefined` at each index: read groups through `.exec()`, and for every match call `.exec()` in a loop on a pattern with the `g` flag.

```ts
import { regex } from "@zotlit/config/regex";

const semver = regex("^(\\d+)\\.(\\d+)\\.(\\d+)$");
// semver.exec(text)?.[1]: `${number}`

const email = regex("^(?<name>\\w+)@(?<domain>\\w+\\.\\w+)$");
const m = email.exec(input);
if (m) m.groups.domain; // `${string}.${string}`, no cast
```

A named group that the pattern does not have is a type error. A positional index past the last group compiles: `exec(text)?.[4]` on a pattern with three groups types as the union of the match and its groups, so count the groups yourself.

## Type errors that the message does not explain

- **The parameter type is `never`.** arkregex cannot parse a hole directly after a character class (`[ab]${hole}`, `[ab]*?${hole}`): wrap the hole in `(?:...)`. It also gives `never` for a pattern whose type is a union of a template and a plain literal: build one `regex(...)` for each member.
- **Type is excessively deep.** First ask whether a regular expression is the right tool: a parser, string methods, or Effect's `Schema.TemplateLiteralParser` for a fixed-shape string. When a regular expression is still right:
  - code reads a group: give the types by hand with `regex.as<Pattern, { captures: [...] } | { names: {...} }>("…")`;
  - no code reads a group and the pattern is one literal: write a regex literal;
  - no code reads a group and the pattern joins const fragments: ``regex.as(`…`)`` with no type arguments.

## Imprecise types

A character class such as `[a-z]` infers as `string`, not a union of letters. A group that can match the empty string, such as `(\d*)`, types as `${number}`, which leaves out `""`: write `(\d+)?`, which types as `${number} | undefined`, or give the types with `regex.as`. For the full API and its FAQ, read `node_modules/arkregex/README.md` in `packages/config`.

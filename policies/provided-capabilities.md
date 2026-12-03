# Provided capabilities

A general capability is hashing and other crypto, encoding, an HTTP server, client or router, RPC, CLI parsing, scheduling, streams, schema validation and the like. Take it from the first source that has it:

1. The module of the installed Effect.
2. The host platform API (web platform APIs, the `obsidian` module, `node:` modules where the code runs on Node).
3. A maintained library that the workspace already depends on.

Hand-written code for such a capability names in its commit message or ticket why a source above it does not fit, as a measurement (size, speed, a runtime the source lacks such as the mobile Web Worker), and records the maintainer's agreement. Check each new helper, parser, server, hash or codec in the diff for a hit. A hit without that reason and agreement is a finding: the lander fixes it, or the record carries the maintainer's waiver.

## Find what Effect provides

Resolve the installed `effect` from the workspace that the diff changes, so the version is the one the code runs on. Run from that workspace directory:

```sh
node -p "Object.keys(require('effect/package.json').exports).join(' ')"
rg -il '<concept>' "$(dirname "$(node -p "require.resolve('effect/package.json')")")/dist" --glob '*.d.ts'
```

The first command lists the export groups and the top-level modules. The second searches the declarations for the concept (`sha256`, `base64`, `router`). Read the hit's `AGENTS.md` and `ai-docs/src/` topic of the package before judging that it does not fit.

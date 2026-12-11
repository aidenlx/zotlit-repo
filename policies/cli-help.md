# CLI help

Help text and reference live in code, generated from the same registries the handlers use.

## Node.js scripts

Build the yargs epilogue from the same constants the handlers run.

A script that agents run prints plain text. A pass prints one result line. A failure ends with the failed step and the path of its full log.

## Obsidian CLI

Expose a guide subcommand that renders reference sections from the handler's own constants and vocabularies — the Template Workbench `guide.ts` is the pattern.

Fail each handler with an `Error` whose message the caller can act on.

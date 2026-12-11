# Coding standards

Judgment calls that no check enforces. A review of a diff that touches these paths checks them. Apply the root standards too; local exceptions have the scope stated below. Keep implementation context in `AGENTS.md`.

## Policies

- [Chrome injection](policies/chrome-injection.md)
- [Localization](policies/localization.md)
- [Patching reader internals](policies/reader-patching.md)
- [Zotero 9 / 10 API shapes](policies/zotero-api-shapes.md)

## Logging

Log with `getLogger` from `@logtape/logtape` under `["zotlit", "zotero", ...]`. Only `setupLogging()` in `src/lib/logger.ts` calls `configure()`.

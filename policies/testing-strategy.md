# Testing strategy

- **Effect code:** Share one built Layer across cases with `layer(…)` from `@effect/vitest`. The installed `effect` package's `ai-docs/src/09_testing/` holds the patterns. A package adds `@effect/vitest` from the catalog with its first Effect test. A case reads a service's Stream from the service itself, with `Stream.runForEach` on a forked fiber.
- **Service fakes:** A fake that several tests share lives in a `__fixtures__` file or folder. A fake's Effect members fail typed, as the real ones do, and at least one test of each consumer runs on the real layer.
- **Obsidian callback migrations:** Compare Zotero RDP program strings with the base revision and preserve their JavaScript byte-for-byte. TypeScript assertions inside raw strings reach Zotero unchanged.
- **Shared work:** Count a step that runs once per join, such as a refresh request. Remove the sharing and show that the count fails even when callers get the same answers.

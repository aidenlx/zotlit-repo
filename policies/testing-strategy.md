# Testing strategy

- **Integration first, one e2e journey per spec:** Prove features through real modules. Test behavior below the user interface in package integration tests. Each spec has one e2e journey that walks its user workflow through the running app; extend an existing journey when it reaches the workflow.
- **Unit-test scope:** Use unit tests for syntax, queries, and dense pure logic. List failure modes before writing an isolated test. DOM-environment tests (happy-dom or jsdom) belong to the Obsidian plugin workspaces, `apps/reader`, and `packages/ui`, as listed in `packages/scripts/lib/test-policy.ts`. Prove docs-site UI behaviour with a pure function in a `*.test.ts` file plus the e2e journey or a browser check.
- **Boundary mocks:** Mock only process, network, and OS boundaries. Assert outputs and effects.
- **Behavior:** Test the behavior a file produces. Use fixtures for test data. A shipped default template (`packages/templates/defaults/`) or stylesheet is test input: import it with `?raw`.
- **Markup:** A unit test asserts what an element does or says: its text, role, state, or data attributes. Classes and selectors that match them are how the host draws the element; assert them in an `*.e2e.ts` test. A selector finds an element that Obsidian or CodeMirror draws by the host's own class (`packages/config/oxlint-host-classes.ts`).
- **Matrices:** Give each distinct behavior one case. A combination of inputs joins the matrix only when it changes the outcome.
- **Test gates:** Run every test in a package's `test` task or the root `test:eval-runtime` task, and every `*.e2e.ts` file in the `@zotlit/e2e` `e2e` task, which `pnpm verify --release` runs in a Run Container.
- **Performance budgets.** When adding or changing a hardware-sensitive E2E timing limit, keep correctness assertions and timing reports in ordinary E2E. Enforce the limit only when the optional performance run is enabled. Include the case in `pnpm e2e:performance` so the command exercises the limit. Use the reference machine and run conditions in [ADR 0116](../docs/adr/0116-e2e-timing-limits-use-a-reference-machine.md).
- **Baseline:** `packages/config/oxlint-tests-baseline.json` holds, for each test rule, the count of findings in each file that predates the rule. `pnpm lint:test-gates` keeps each count equal to its file, and a count only goes down. A new rule seeds its entries when it lands.
- **Regression issues:** Cite the issue in a regression test. Add a test when the existing behavior tests leave a gap. A deliberate behavior change gets its test first, seen red on the old code. A test of a join or share counts a step that runs once per join, such as the refresh call, and is seen red with the join removed.
- **Effect code:** Test it with `@effect/vitest`: `it.effect` per case, `layer(…)` to share one built Layer across cases, and `TestClock` and `TestConsole` from `effect/testing` for time and console output ([Effect timing](test-timing.md)). The installed `effect` package's `ai-docs/src/09_testing/` holds the patterns. A package adds `@effect/vitest` from the catalog with its first Effect test. In `apps/obsidian`, tests import `@effect/vitest`, and the `effectEntry` Vite plugin resolves it to `packages/plugin-kernel/src/effect-vitest.ts`, which adds the plugin's runtime services. A case reads a service's Stream from the service itself, with `Stream.runForEach` on a forked fiber.
- **Service fakes:** A fake of an Effect service or an Obsidian object keeps its real type, so typecheck reports it when the real shape changes. A layer takes `Layer.mock(Tag, { … })`, which fails on a member the test leaves out, or `Layer.succeed(Tag, Tag.of({ … }))`. A legacy consumer takes `stubService<T>(name, { … })` (`packages/plugin-kernel/src/__fixtures__/service-stub.ts`). An Obsidian source is a capability test layer (`layerHostApp`, `MemoryMetadataCache`), and plain Obsidian data has a type annotation. A fake that several tests share lives in its service's `__fixtures__.ts`. A fake's Effect members fail typed, as the real ones do, and at least one test of each consumer runs on the real layer.

  ```ts
  const settings = Layer.mock(PluginSettings, {
    current: Effect.succeed(defaults),
  });
  ```

- **Obsidian callback migrations:** Compare Zotero RDP program strings with the base revision and preserve their JavaScript byte-for-byte. TypeScript assertions inside raw strings reach Zotero unchanged.
- **Static rules:** Prefer a type or lint rule for a static authoring constraint.

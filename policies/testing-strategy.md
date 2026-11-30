# Testing strategy

- **Integration and E2E first:** Prove multi-module behavior below the user interface through real-module package integration tests. Prove user workflows, UI wiring, and host behavior through running-app `*.e2e.ts` journeys in `@zotlit/e2e`; each spec has one journey, extending an existing area file when it reaches the workflow.
- **Unit-test scope:** Because integration and E2E tests cover real wiring, reserve unit tests for their specific strengths: syntax, queries, dense pure logic, pure presentation decision matrices, and boundary failure modes where many input combinations run in milliseconds with exact failure localization. List failure modes before writing an isolated test; skip trivial pass-throughs and collaborator-heavy orchestration.
- **UI and simulated DOM:** Follow [UI testing](ui-testing.md) for humble views, running-app proof vs maintained E2E journeys, allowed simulated-DOM cases (`packages/scripts/lib/test-policy.ts`), markup selectors, and `themeHook` contracts.
- **Boundary mocks:** Mock only process, network, and OS boundaries. Assert outputs and effects. A repository module that holds only a boundary call is a boundary adapter: `packages/config/oxlint-boundary-adapters.ts` lists each one, and a test may mock a listed module. Pass any other collaborator in.
- **Behavior:** Test the behavior a file produces. Use fixtures for test data. A shipped asset is test input: import it with `?raw`. A shipped asset is a default template (`packages/templates/defaults/`), a brand SVG (`assets/logo/`), or a stylesheet.
- **Matrices:** Give each distinct behavior one case. A combination of inputs joins the matrix only when it changes the outcome.
- **Test gates:** Run every test in a package's `test` task or the root `test:eval-runtime` task, and every `*.e2e.ts` file in the `@zotlit/e2e` `e2e` task, which `pnpm verify --release` runs in a Run Container.
- **Performance budgets.** When adding or changing a hardware-sensitive E2E timing limit, keep correctness assertions and timing reports in ordinary E2E. Enforce the limit only when the optional performance run is enabled. Include the case in `pnpm e2e:performance` so the command exercises the limit. Use the reference machine and run conditions in [ADR 0116](../docs/adr/0116-e2e-timing-limits-use-a-reference-machine.md).
- **Test rules:** Each test rule reports every breach in every test file. A new rule lands together with the fixes for its findings.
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

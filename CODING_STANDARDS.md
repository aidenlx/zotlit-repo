# Coding standards

Judgment calls that no check enforces. A review of a diff that touches these paths checks them. Keep implementation context in `AGENTS.md`.

## Policies

- [CLI help](policies/cli-help.md)
- [CLI + skill pair](policies/cli-skill-pair.md)
- [Fixture pages](policies/fixture-pages.md)
- [:has() selectors](policies/has-selectors.md)
- [Host state](policies/host-state.md)
- [IME input](policies/ime-input.md)
- [Input validation](policies/input-validation.md)
- [Lint plugins](policies/lint-plugins.md)
- [Logging](policies/logging.md)
- [Observability](policies/observability.md)
- [Package and workspace roots](policies/package-roots.md)
- [Provided capabilities](policies/provided-capabilities.md)
- [Resource disposal](policies/resource-disposal.md)
- [Search text](policies/search-text.md)
- [Tautological tests](policies/tautological-tests.md)
- [Test timing](policies/test-timing.md)
- [Testing strategy](policies/testing-strategy.md)
- [UI testing](policies/ui-testing.md)
- [Vocabulary](policies/vocabulary.md)

## Obsidian integration

For an Obsidian host or feature package that uses views, vault state, services, settings, or UI, apply the corresponding [Obsidian policies](apps/obsidian/CODING_STANDARDS.md). The host can compose code whose implementation lives under `packages/`.

## Shared desktop app

- For changes to desktop admission, windows, clipboard, or vault ownership, check the [e2e standards](packages/e2e/CODING_STANDARDS.md). Verify that the guest uses isolated app state and that host tools preserve the developer’s desktop. Update the guide when the operating procedure changes.

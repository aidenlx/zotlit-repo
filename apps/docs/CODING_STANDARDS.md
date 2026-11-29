# Coding standards

Review-only policy index for apps/docs. Load these during standards review. Apply the root standards too; local exceptions have the scope stated below. Keep implementation context in `AGENTS.md`.

## Policies

- [i18n](policies/i18n.md)
- [UI Labels](policies/ui-labels.md)

## Design

The lint holds the tokens and the kit. For typography, theme, chrome, or layout changes, review the judgement calls against the prose of [DESIGN.md](DESIGN.md): render the affected surface at 1440px and 700px in both color schemes, and use `/interface-review`. A class string passed to a Fumadocs component holds one utility per property group, because Fumadocs merges it with its own merger: a custom size beside a colour goes in a combined utility such as `label-voice-sm`.

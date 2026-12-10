# The Workbench check refuses an invalid document identity

`zotlit:template-check` predicts what happens when a source is used, and an agent reads a passing answer as permission to save. So a document whose identity the vault rejects (a Template Draft whose manifest ID is neither `default` nor a Profile ID of 12 letters or digits, or a Shared Partial with a Reserved Partial Name) is refused, not reported as a check that passed. A refusal raised before parsing carries no `checks` map, and one raised from parsing carries the check that failed, because one shape for both would make one of the two answers untrue. The check verifies the complete installed Shared Partial registry and the Citation Template, because a dynamic Eta include can select a dependency at render time.

## Considered Options

- **Report the invalid identity as a failed check.** Rejected: it claims that a check ran against a document the vault does not accept, and an output selector could hide it.
- **Report a diagnostic and check the source anyway**, as ADR 0039 does for an unevaluable Profile Match. Rejected here: ADR 0039 governs configuration that must not block note creation, while the check exists to predict the saved result.

## Consequences

- The Note Preview is a human surface, so it keeps rendering a draft with an invalid Profile ID (ADR 0031, ADR 0039). The Profile binding therefore has a validated entry point and a separate unvalidated one.
- A check answer always includes the top-level Diagnostic Report when it is represented as lines, also without `evidence=full`.
- A refusal added to a published Template Workbench CLI Contract moves its version, because a call that used to succeed now fails.

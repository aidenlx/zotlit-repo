# Scope of the account models

## Bounds

The checks are exhaustive only inside these bounds:

- **PluginAttempt:** `MaxAtt = 3` sign-in attempts, `Dup = 2` callbacks for each browser attempt (a link opened twice), `MaxRestarts = 1` restart of Obsidian.
- **Tokens:** one vault that changes (A) and one beside it (B), one stray 401, one credential change or Sign out all vaults, and time in three steps: the send, 5 s, 10 s. It has no numeric constant; the configs choose the faults (`FaultSet`, `Faults`).

## What the models leave out

The model resends a refresh only when a read or Check again asks for it, as the code does: the code reads `navigator.onLine` (`core/ports.ts`) and asks the account host for its discovery document (`reachable` in `core/oauth.ts`) only before a send, and has no step for the return of the network. Only the control policy `"auto"` resends by itself. An earlier version of the model also resent under the design policy when the network returned; that was a model error, and its fix changed no verdict.

- **The 5 s drop with a refresh in flight.** When 5 s pass while a refresh waits for its answer, the code marks the window as passed and drops the tokens as soon as that refresh fails. The model drops at the 10 s step (`WindowEnds`).
- A refresh that is not sent because the issuer is not `https` (`notSent`). The model has only the down network (`RefreshNotSent`): `navigator.onLine` is false, or the account host does not answer the request with no token that goes first.
- **The time between the check of the host and the refresh.** The model does not order a network failure against that check. With `net = "down"` at a refresh with no mark it lets both `RefreshNotSent` (the check got no answer) and `NoAnswer` (the check got an answer, then the network failed before the answer of the refresh) happen; the code takes one of them. With the unsettled mark the code checks the window and sends no check, so only `NoAnswer` happens.
- A refusal of the token endpoint (`RefreshRefused`, a 429 or 503 at the refresh).
- After a reuse, the api also refuses the access tokens issued before it. In the model, vault B keeps its access token until it expires. `OtherVaultKept` is checked when the sign-ins end, so this changes no verdict.
- **A restart.** Tokens has no restart. `session.restore` reads a stored unsettled mark again and can drop the tokens at the start (`holdMark`).
- **The order of the two windows.** The model assumes that the 5 s window of the plugin ends before the 10 s window of the cloud. It cannot see `RESEND_WINDOW_MS`: a change to 12 s passes the check (see step 5 of SKILL.md).
- **The sign-out guard.** `queuesToken` (`core/sign-out.ts`) queues no revocation of a refresh token with the unsettled mark, which keeps `OtherVaultKept` true at a sign-out. Tokens drops the tokens at a sign-out and leaves the revocation out, so no config checks this guard.
- The browser pages, the revocation queue, the notices, and the parts of the cloud that the stand-in of `@zotlit/cloud-testing` gives.


# Scope of the account models

## Bounds

The checks are exhaustive only inside these bounds:

- **PluginAttempt:** `MaxAtt = 3` sign-in attempts, `Dup = 2` callbacks for each browser attempt (a link opened twice), `MaxRestarts = 1` restart of Obsidian.
- **Tokens:** one vault that changes (A) and one beside it (B), one stray 401, one credential change or Sign out all vaults, one restart, and time in two steps after a rotation: within 10 s and later. It has no numeric constant; the configs choose the faults (`FaultSet`, `Faults`).

## What the models leave out

The model sends a refresh, and sends it again while the mark is set, only when a read or Check again asks for it, as the code does: the code reads `navigator.onLine` (`core/ports.ts`) and asks the account host for its discovery document (`reachable` in `core/oauth.ts`) before each refresh, and has no timer and no step for the return of the network.

- A refresh that is not sent because the issuer is not `https` (`notSent`). The model has only the down network (`RefreshNotSent`): `navigator.onLine` is false, or the account host does not answer the request with no token that goes first.
- **The time between the check of the host and the refresh.** The model does not order a network failure against that check. With `net = "down"` at a refresh it lets both `RefreshNotSent` (the check got no answer) and `NoAnswer` (the check got an answer, then the network failed before the answer of the refresh) happen; the code takes one of them.
- A refusal of the token endpoint (`RefreshRefused`, a 429 or 503 at the refresh).
- Under `WipeScope` `"pair"` (the cloud before zotlit-cloud#134), the api also refused the access tokens that vault B had after a reuse. In the model, vault B keeps its access token until it expires. `OtherVaultKept` is checked when the sign-ins end, so this changes no verdict.
- **A kill while a refresh is in flight.** `Restart` happens only while no request is in flight. The code writes the mark after the refresh fails, so a kill before the answer leaves no mark, and the next start sends the same refresh token as a plain refresh; the cloud answers it as it answers a resend.
- **The sign-out guard.** `queuesToken` (`core/sign-out.ts`) queues no revocation of a refresh token with the unsettled mark: the revocation of a retired token ends the family of that vault, and when it crosses a late refresh of the same token, the library ends every vault of the account (ADR 0005 of ZotLit Home). Tokens drops the tokens at a sign-out and leaves the revocation out, so no config checks this guard.
- The browser pages, the revocation queue, the notices, and the parts of the cloud that the stand-in of `@zotlit/cloud-testing` gives.


---
name: verify-account-models
description: "Check a change to the plugin's session or sign-in attempt against the TLA+ models Tokens and PluginAttempt in packages/account/models. Use when a change touches a file that this skill lists as covered, a model, a config or MANIFEST.md, or when a model check fails."
---

# Verify the account models

Two TLA+ models describe the account code of the plugin. A test checks the cases someone wrote; a model check tries every order of the modelled steps. Each rule is one promise to the researcher, such as "what happens in vault A never ends vault B".

- **Tokens:** the account row of a vault, its access token, the refresh with the reuse window of the cloud, the account read of the api, and a second vault of the same account.
- **PluginAttempt:** the browser sign-in and the code sign-in on one account row: switch to a code, Cancel, the callback check and consume, the exchange, route expiry, a restart, the first account read.

## Covered code

Sync commit: `2f22a7480` on `next`. At this commit the models describe the code below. Paths are under `packages/account/src/`, and the paths that start with `device-grant/` are under `packages/device-grant/src/`.

| Model | File | What the model describes |
| --- | --- | --- |
| Tokens | `core/tokens.ts` | machine `Tokens.session` |
| Tokens | `core/session.ts` | `unsettle`, `refresh`, `notSent`, `forcedRefresh`, `access`, `readMe`, `restore`, `end` and `signedOutByServer` with the cause that they store |
| Tokens | `core/session-record.ts` | the stored end of a session, which takes the place of the tokens |
| Tokens, PluginAttempt | `core/state.ts` | machine `Account.row` |
| Tokens | `obsidian/page-model.ts` | the row text and its buttons |
| Tokens | `core/read-failure.ts` | `failedRead`: the warning of each refused read |
| Tokens | `device-grant/transport.ts` | `REQUEST_DEADLINE` (the 15 s time-out) |
| Tokens | `device-grant/oauth-requests.ts` | the token request (`answered`, `token`): `invalidGrant`, `signInEnd`, `refusal` and the transport failure that choose the branch of a refresh |
| Tokens | `core/oauth.ts` | `reachable`, the request with no token that `notSent` sends before each refresh |
| Tokens, PluginAttempt | `core/account.ts` | `reload`, `readFor` and `load` with the retry wait, the `ended` hook of `makeSession`, `signOut`, the shared token lock |
| PluginAttempt | `core/sign-in-attempt.ts` | `signIn`, `startCode`, `signInWithCode`, `cancel`, `finishSignIn`, `pollCode`, `receiveCallback` (`callbackDecision`, `arrivalDecision`, the consume), `restore` |
| PluginAttempt | `device-grant/code-poll.ts` | `pollDeviceToken`, the loop of `pollCode`: it ends at the tokens, at a refused code or at the expiry of the code |
| PluginAttempt | `core/ended.ts` | machine `Authorize.endedKnown`: the ended and withdrawn attempts |
| PluginAttempt | `obsidian/storage.ts` | the `PendingStore`: the routes, their transactions, `withdraw` and `end` |

The models leave out `core/sheet.ts`, `core/sign-out.ts`, `core/revocation-queue.ts` and `obsidian/callback-link.ts`: the browser pages, the revocation queue and the notices.

A change touches the covered code when it edits a listed function or machine, renames or moves one, or adds code that writes the same state (the tokens, the unsettled mark, the row, the routes, the ended attempts).

## Run

```sh
mise run models               # every config: about 50 s, 94 s on a first run that downloads the tool
mise run models -- Tokens     # one model
mise run models -- Tokens --keep .scratch/models   # keep each run folder
```

The runner is `packages/scripts/scripts/models.ts`. CI runs the same command when a model file or the runner changes; the check is not required.

Read each run folder with the pstack `/statechart` skill: it gives each broken rule as its shortest path, and it draws the chart of `chart-tk`.

## After a change to covered code

1. Read the diff of the covered files from the sync commit. For each change, decide: no effect on what the models describe; the model no longer describes the code; the promise changed on purpose (cite the test, comment or commit that says so); or the promise may be broken.
2. Change the model from the code, before you run it. One indivisible step in the code stays one action in the model. Change a rule only for a promise that changed on purpose. Never weaken a rule or a model to make a run pass.
3. Update `MANIFEST.md` for each config whose role or expected verdict changes, and run `mise run models`.
4. When the check passes, break the new code the way the rule guards against, and confirm that the matching config breaks the rule. Then drop the break.
5. A time that the model has no value for, such as `REQUEST_DEADLINE` or the hour of an access token, passes the check when it changes. When one changes, check by hand the order that the model assumes: an access token never expires inside one read.
6. Move the sync commit to a commit on `next` only after you confirmed that the models describe the code there, and update the table above.

## A failed check: a defect or a wrong model

Replay the shortest path of the run against the code, one action at a time. Tests replay Tokens paths, and their titles name the config (`core/state.test.ts`, `core/account.test.ts`, `core/account-failures.test.ts`, `core/transport.test.ts`). No test names a PluginAttempt config: `core/sign-in-attempt.test.ts` and `core/account-failures.test.ts` test the same steps by their plain names.

- A step that cannot happen in the code means the model is wrong. Fix the model from the code and say what was wrong.
- When every step can happen, the code has a defect. Report the path in the code's words and the harm in one sentence, and run the path on the product with normal inputs and timing. When it occurs, follow "Fix, then merge" of the workspace map.
- For a defect, keep the model edit that describes the code, and keep the Expected column at the promise (`holds`), so the check stays red until the code is fixed. When only held timing or an injected fault reaches the path, change the row to `accepted residual` and write that reason in it. A fix that changes a promise to the user is a call for the maintainer.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds of each check and what the models leave out or assume: read it before you trust a pass. The main gaps: a second holder of the tokens, a refusal of the token endpoint, and the sign-out guard `queuesToken`.

For drift that built up over many commits, run the pstack `/maintain-formal-verification-skill` with this skill as its input.

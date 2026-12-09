---
name: verify-account-models
description: "Check a change to the plugin's session or sign-in attempt against the TLA+ models Tokens and PluginAttempt in packages/account/models. Use when a change touches a file that this skill lists as covered, a model, a config or MANIFEST.md, or when a model check fails."
---

# Verify the account models

Two TLA+ models describe the account code of the plugin. A test checks the cases someone wrote; a model check tries every order of the modelled steps. Each rule is one promise to the researcher, such as "what happens in vault A never ends vault B".

- **Tokens:** the account row of a vault, its access token, the refresh with the reuse window of the cloud, the account read of the api, and a second vault of the same account.
- **PluginAttempt:** the browser sign-in and the code sign-in on one account row: switch to a code, Cancel, the callback check and consume, the exchange, route expiry, a restart, the first account read.

## Covered code

Sync commit: `2f22a7480` on `next`. At this commit the models describe the code below. Paths are under `packages/account/src/`.

| Model | File | What the model describes |
| --- | --- | --- |
| Tokens | `core/tokens.ts` | machine `Tokens.session`, `RESEND_WINDOW_MS` |
| Tokens | `core/session.ts` | `unsettle`, `refresh`, `notSent`, `forcedRefresh`, `access`, `readMe`, `windowOpen`, `holdMark` |
| Tokens, PluginAttempt | `core/state.ts` | machine `Account.row` |
| Tokens | `core/page-model.ts` | the row text and its buttons |
| Tokens | `core/read-failure.ts` | `failedRead`: the warning of each refused read |
| Tokens | `core/transport.ts` | `REQUEST_DEADLINE` (the 15 s time-out) |
| Tokens | `core/oauth.ts` | the token request: `invalidGrant`, `refusal` and the transport failure that choose the branch of a refresh |
| Tokens, PluginAttempt | `core/account.ts` | `reload`, `readFor` and `load` with the retry wait, the `ended` hook of `makeSession`, `signOut`, the shared token lock |
| PluginAttempt | `core/sign-in-attempt.ts` | `signIn`, `startCode`, `signInWithCode`, `cancel`, `finishSignIn`, `pollCode`, `receiveCallback` (`callbackDecision`, `arrivalDecision`, the consume), `restore` |
| PluginAttempt | `core/ended.ts` | machine `Authorize.endedKnown`: the ended and withdrawn attempts |
| PluginAttempt | `obsidian/storage.ts` | the `PendingStore`: the routes, their transactions, `withdraw` and `end` |

The models leave out `core/sheet.ts`, `core/sign-out.ts`, `core/revocation-queue.ts` and `obsidian/callback-link.ts`: the browser pages, the revocation queue and the notices.

A change touches the covered code when it edits a listed function or machine, renames or moves one, or adds code that writes the same state (the tokens, the unsettled mark, the row, the routes, the ended attempts).

## Run

```sh
mise run models               # every config, about 1 min
mise run models -- Tokens     # one model
mise run models -- Tokens --keep .scratch/models   # keep each run folder
```

The command runs each config of `packages/account/models/` with pstack's statechart tool at a fixed commit and compares the verdict with the Expected column of `MANIFEST.md`. It also fails when a rule has no neg control config that breaks it. The first run downloads the tool, Java and TLC. CI runs the same command when a model file or the runner changes; the check is not required.

Read each run folder with the pstack `/statechart` skill: it gives each broken rule as its shortest path, and it draws the chart of `chart-tk`.

## After a change to covered code

1. Read the diff of the covered files from the sync commit. For each change, decide: no effect on what the models describe; the model no longer describes the code; the promise changed on purpose (cite the test, comment or commit that says so); or the promise may be broken.
2. Change the model from the code, before you run it. One indivisible step in the code stays one action in the model. Change a rule only for a promise that changed on purpose. Never weaken a rule or a model to make a run pass.
3. Update `MANIFEST.md` for each config whose role or expected verdict changes, and run `mise run models`.
4. When the check passes, break the new code the way the rule guards against, and confirm that the matching config breaks the rule. Then drop the break.
5. Move the sync commit to a commit on `next` only after you confirmed that the models describe the code there, and update the table above.

## A failed check: a defect or a wrong model

Replay the shortest path of the run against the code, one action at a time. The tests replay model paths too: their titles name the config (`core/tokens.test.ts`, `core/state.test.ts`, `core/account-failures.test.ts`).

- A step that cannot happen in the code means the model is wrong. Fix the model from the code and say what was wrong.
- When every step can happen, the code has a defect. Report the path in the code's words and the harm in one sentence. Change product code only when the user asks.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## What the models leave out

- **The 5 s drop with a refresh in flight.** When 5 s pass while a refresh waits for its answer, the code marks the window as passed and drops the tokens as soon as that refresh fails. The model drops at the 10 s step (`WindowEnds`).
- A refresh that is not sent because the issuer is not `https` (`notSent`). The model has only the offline case (`RefreshNotSent`).
- A refusal of the token endpoint (`RefreshRefused`, a 429 or 503 at the refresh).
- After a reuse, the api also refuses the access tokens issued before it. In the model, vault B keeps its access token until it expires. `OtherVaultKept` is checked when the sign-ins end, so this changes no verdict.
- The browser pages, the revocation queue, the notices, and the parts of the cloud that the stand-in of `@zotlit/cloud-testing` gives.

For drift that built up over many commits, run the pstack `/maintain-formal-verification-skill` with this skill as its input.

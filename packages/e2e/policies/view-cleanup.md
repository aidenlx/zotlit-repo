# View cleanup

The next case in a file opens the same views on the same files, so each case starts without the tabs and the new files of the case before it. [run-vault-guard.ts](../src/run-vault-guard.ts) does this after each case, a failed one included: it closes each extra tab and deletes each new file. A file that the case moved is not new: it stays where the case left it. When the next `beforeAll` creates a file, give it a path that no case before it leaves, because the guard takes that path for a late write and deletes it. Two files set its `restore` option because their later cases use what an earlier case made: `literature-notes` keeps new files, and `walkthrough` keeps new files and tabs.

A case restores all other state that it changes, as the root [test isolation](../../../policies/test-isolation.md) policy requires: settings, plugin state, the content of a file, a Fixture file that it moves or deletes, and a tab that it closes. Plugin state can name a file that the guard deletes: a case that customizes the Default Profile ends with `profile.restoreDefault`, because ZotLit otherwise reports the deleted document as missing in the next case.

- Register each cleanup on the eval's `await using` `AsyncDisposableStack` right after the state it undoes, before the first action that can throw. Assertions in the test file then read a vault already restored.

The reviewer checks each new `obRun` that changes such state: every cleanup sits on the stack before the code that can fail.

# Test timing

- **Completion:** Await an operation's completion signal instead of fixed sleeps or counted microtask flushes.
- **Clocks:** Drive time-dependent behavior with fake time. Attach rejection assertions before advancing it. Advance once past a known deadline; poll only for an arrival whose time the test cannot name.
- **Schedulers:** Await each subsystem's readiness separately. Advance timers inside the UI framework's test-update scope.
- **Polling:** Prefer a completion signal (a refreshed, ready, or indexed promise) over polling. When an arrival time cannot be named in a non-Effect test (such as `obRunUntil` in `*.e2e.ts`), gate entry on the operation's completion signal, poll until every asserted field holds, bound retries, and throw the last assertion error on exhaustion. Check absence after the triggering operation completes. Avoid `MutationObserver` and DOM-polling waits in simulated DOM ([UI testing](ui-testing.md)).
- **Events:** Inject controlled events at the tested boundary; use real external delivery when delivery itself is the subject.
- **Effect:** A fake that takes time sleeps on the `TestClock`; the case waits until that sleep is armed, then advances it with `TestClock.adjust`. Let virtual work a case started finish before the case ends: a scope close waits for uninterruptible work, and the clock stops when the case does. A fiber from `Effect.forkChild` starts at the case's next yield; a case that needs it running before the next step forks it with `{ startImmediately: true }` or yields first.

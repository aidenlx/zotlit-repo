# Scope of the sync schedule models

## Bounds

The checks are exhaustive only inside these bounds:

- **SyncSchedule:** one step of time is 5 minutes. `failures` stops at `MaxFail`, which the model computes from `RECOVERY_DELAY` and `LONGEST_RECOVERY_DELAY`: 5, the first count where `recoveryDelay` reaches 60 minutes. The recovery fiber compares the count with a flag (`failuresMoved`), not with the number, so the stop hides no change of the count: SyncSchedule-neg-2a6fcfbd0-rearm shows the rearm defect at 60-minute waits too. The configs of HourBound let the stream report at most 2 changes inside the 60 minutes that they count (`MaxCh`), and leave out Sync now (`Users = FALSE`). Outside those 60 minutes the stream can report any number of changes.
- **LibraryStream:** one step of time is 10 seconds. `failures` stops at `MaxFail`, which the model computes from `FIRST_RETRY` and `LONGEST_RETRY`: 7, the first count where `delayAfter` reaches 10 minutes. The window of ConnectBound and ResyncBound opens at a connection or at a changed that the session emits: the 60 minutes with the most of them start at one.

## What the steps hide

- **5-minute steps.** Each timer of `schedule.ts` is a multiple of 5 minutes, so the model keeps each wait exact. The steps between two Ticks happen at the same moment, in each order, so the model loses the spacing of events that are less than 5 minutes apart.
- **The times of the stream in SyncSchedule.** The stream of SyncSchedule can connect again at once after a close. Its count of changes is free there; LibraryStream bounds it.
- **The 10 seconds of a wake.** In SyncSchedule, TenSeconds and Tick are the only steps that let a return of the network wake again, and the wake and the count of returns start again together. So the model does not check two returns that are less than 10 seconds apart on two sides of such a step. In LibraryStream one step is 10 seconds, with the same limit.
- **The length of a sync.** A sync ends at the moment it starts or any number of steps later, as a success or a failure. A real sync takes seconds to minutes.
- **Same-moment races.** A fiber that wakes at a step (a timer, the loop, the recovery fiber) acts before an outside event of the same moment: a sync that ends, the user, the stream. In the runtime, a sync that ends in the same millisecond as a timer can come first.
- **The retry of the server.** LibraryStream uses the shortest possible wait. The decoder of `connected` in `packages/zotero-api/src/stream.ts` limits `retry` to 10 s through 10 minutes. The model uses the minimum of 10 s, the same as `FIRST_RETRY`. The zero-retry control removes this minimum.

## What the models assume

- **The user.** `activity.ts` is a free on and off: the user can go away and come back at each step. The models do not check `IDLE_AFTER`.
- **The outcome of a sync** is free: the Zotero Web API can refuse, fail or succeed at each sync.
- **The network.** It can return at each moment and any number of times (`Returns`), also with no loss before it. The bounds add one for each return that ends a wait, so no rule limits the syncs and connections of a network that comes and goes for an hour. The rows of an old commit set `Returns` to FALSE: that code had no wake.
- **4403.** The Zotero stream server sends 4403 only in its key check, before `subscriptionsCreated`. LibraryStream-obs-refuse-after-subscribe shows what another server could cause.
- **A good sync** comes at any moment in LibraryStream: the model does not tie it to SyncSchedule.

## What the models leave out

- Sync now while a sync runs. `syncNow` then joins `runs.current` and starts no sync. When no sync runs at `syncStep` and one begins before its `enqueue` runs, `runs.begin` returns that same run. So this branch starts no sync that a rule counts.
- The joins that the models do not reach. SyncSchedule reaches a join only through Sync now. In the code, `syncStep(true)` also joins a sync that a key change or a change of the settings began (`configureNow`, `firstSync`), and `onJoin` keeps a change due there too.
- The other fix of the join. The code keeps `due` through the join, so the outcome of the joined sync counts in `failures`. A fix in `syncStep` that begins its own sync after the join would count only its own sync, but it would begin that sync with no check of `active`. No row models it.

- A key change: `libraryStream` starts a new session (`Stream.switchMap`) with `failures = 0` and a connection at once, also while the user is not active. `selectKeySecret`, `followKey`, `reconfigure` and `firstSync` start a sync on a change of the key or the settings. Each is the user's own action or a settings change, and each can repeat with no bound.
- `changesNothing` and `committed`: a `topicUpdated` at the committed version makes no sync. The models let each real change make a sync.
- The wake of a request that waits inside a sync (`retryTransient` in `packages/web-library/src/api-client.ts`). It starts no sync: the tests of that file hold its times.
- The stop of a sync (`stopSync`), the Worker that stops (`halt`), a supersede on a key change (`runs.supersede`).
- A `syncStep` that starts no Worker request (`!facade`, `unavailable`): the models count it as a sync.
- The requests inside one sync: a sync is one start. `request-budget.ts` and `pnpm check:requests` measure the requests of each sync against the fake API.

## What no rule sees

- **Fewer requests.** A wait that is too long, or a sync or a connection that does not come, breaks no rule: the rules guard against more requests, not fewer. ChangeServed is the one rule about a sync that must come, and it reads `due`: a change that keeps `due` but holds the loop with a new guard passes it.
- **The merge of wakes in the stream.** The retry of the server already keeps two connections 10 seconds apart, so ConnectBound holds without the merge: LibraryStream-neg-wakesNotMerged-connections removes both.
- **`activity.ts`.** The promises of the user away read `active`, the output of `activity.ts`. The models keep it free, so a change of `IDLE_AFTER` or of the events that count as activity breaks no rule.
- **The lists of a VIEW.** The runner refuses a rule in `RulesViewRules` or `BoundViewRules` that reads a variable that the view leaves out. It reads the names in the text of the rule and of each operator that the rule calls, at any depth. It does not parse TLA+: it reads only operators defined at the start of a line (`Name ==`, `Name(a) ==`) and the variables of one `VARIABLES` line. It does not see a read through these forms, and it accepts an unsound list through each: a function definition (`F[i \in S] == …`), a `LOCAL` definition, an infix operator definition (`a ++ b == …`), a definition that is indented, a second `VARIABLE` or `VARIABLES` line, and a string that holds `(*`. A parameter or a `LET` name that is the same as a variable counts as a read, and it does not read a module that the model extends. Keep each definition that a listed rule reads as a plain operator at the start of a line, with one `VARIABLES` line. A model that needs another form must check its view lists by hand.

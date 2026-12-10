# Lessons prerender complete and load recordings on demand

## Context

A Learn page must work beside Obsidian, present complete instructions without JavaScript, and avoid starting every clip when it becomes interactive. The editable checklist and the Markdown edition also need the same step order and names.

## Lesson content and navigation

Author a numbered `<Step n={1}>` with the action, a `<Check>`, an optional `<Figure>`, and any `<Fix title="…">` sections. Pair each step with its frontmatter title and picture text. Bind those same step components to frontmatter for Markdown.

Prerender the outcome above a complete checklist and keep all its instructions and stills accessible without scripts.

Load saved progress after mount and keep a lesson marked done once every step has been ticked. If storage denies access, allow the checklist to continue in memory. The hash effect picks the row from the ticks in memory through a ref that the lesson load and each tick set, so blocked storage still keeps the resume target. A lesson switch resets the guard that skips a hash the view wrote, so the first row of the new lesson opens. Accepted limit: the effect wiring has no automated test, because the docs tests are pure-logic unit tests with no component render tests; a browser check on `vite preview` with storage that throws covered it: a tick on step 1 opened step 2, `#1` opened step 1, and the bare URL opened step 2 again with step 1 still ticked. [Resume position](https://github.com/aidenlx/zotlit-repo/issues/107) · [PR 247](https://github.com/aidenlx/zotlit-repo/pull/247)

Keep secondary action styles separate from the MDX module so the player can use them without loading the lesson authoring components.

## Images and playback

Only the active step mounts its lazy player.

All recordings and the landing table demo share one playback turn, which one coordinator owns. Each player hands it a loop that can rest and, when the coordinator may resume it, start; a start reports whether playback began. A new start rests the old holder, and the coordinator queues the rested loop when it can start again. A manually paused recording holds the turn until it leaves the viewport, while another deliberate play can take the turn immediately. Resume the first eligible waiter when the holder ends.

Count pending programmatic plays and pauses separately so their later browser events do not look like reader actions. A pause from reaching the natural end leads into the ended handler and does not claim a manual hold. On a refused play, correct the pending event count when no play event will arrive, and report the start as refused. A refused start ends that player's turn, so the first waiter starts, and the refused loop leaves the queue until its player asks again. [Playback turn follow-up](https://github.com/aidenlx/zotlit-repo/issues/108)

See [Learn and recording design](../../DESIGN.md) and the implementations in `apps/docs/src/components/learn/`, `recording-player.tsx`, and `recording-turn.ts`.

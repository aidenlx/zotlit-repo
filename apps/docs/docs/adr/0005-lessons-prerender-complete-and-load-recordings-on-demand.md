# Lessons prerender complete and load recordings on demand

## Context

A Learn page must work beside Obsidian, present complete instructions without JavaScript, and avoid starting every clip when it becomes interactive. The editable checklist and the Markdown edition also need the same step order and names.

## Lesson content and navigation

Prerender the outcome above a complete checklist and keep all its instructions and stills accessible without scripts.

## Images and playback

Only the active step mounts its lazy player.

All recordings and the landing table demo share one playback turn, which one coordinator owns.

See [Learn and recording design](../../DESIGN.md) and the implementations in `apps/docs/src/components/learn/`, `recording-player.tsx`, and `recording-turn.ts`.

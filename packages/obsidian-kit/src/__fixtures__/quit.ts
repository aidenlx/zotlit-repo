import type { Tasks } from "obsidian";

/** Asks as Obsidian does before it quits, and returns the promises that it then waits for. */
export function askToQuit(ask: (tasks: Tasks) => void): Promise<unknown>[] {
  const waits: Promise<unknown>[] = [];
  ask({
    add: (start) => void waits.push(start()),
    addPromise: (promise) => void waits.push(promise),
    isEmpty: () => waits.length === 0,
    promise: () => Promise.all(waits),
  });
  return waits;
}

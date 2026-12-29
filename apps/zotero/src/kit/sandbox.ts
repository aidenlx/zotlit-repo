/**
 * The add-on scope of Zotero 9, 10 and 11 lacks all three. Preact schedules
 * each redraw with queueMicrotask. Effect makes an AbortController for each
 * Effect.promise, Effect.tryPromise or Effect.callback whose function takes an
 * AbortSignal, and its HttpApiClient tests each request payload against
 * FormData.
 */
export function completeSandboxGlobals(): void {
  if (typeof AbortController === "undefined")
    Components.utils.importGlobalProperties(["AbortController"]);
  if (typeof FormData === "undefined")
    Components.utils.importGlobalProperties(["FormData"]);
  globalThis.queueMicrotask ??= (task) => void Promise.resolve().then(task);
}

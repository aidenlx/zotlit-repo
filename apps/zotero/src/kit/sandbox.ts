/**
 * The add-on scope of Zotero 9, 10 and 11 has no AbortController. Effect makes
 * one for each Effect.promise, Effect.tryPromise or Effect.callback whose
 * function takes an AbortSignal.
 */
export function completeSandboxGlobals(): void {
  if (typeof AbortController === "undefined")
    Components.utils.importGlobalProperties(["AbortController"]);
}

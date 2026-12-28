/**
 * The add-on sandbox of Zotero 10 and 11 has no AbortController. Effect makes
 * one for each HTTP request and each Promise that it can interrupt.
 */
export function completeSandboxGlobals(): void {
  if (typeof AbortController === "undefined")
    Components.utils.importGlobalProperties(["AbortController"]);
}

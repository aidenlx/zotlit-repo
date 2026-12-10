export function startAfterFill(load: () => Promise<unknown>): void {
  Reflect.set(globalThis, "loadRest", load);
}

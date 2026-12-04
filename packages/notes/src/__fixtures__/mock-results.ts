import type { MockResult } from "vitest";

export function returned<T>(result: MockResult<T> | undefined): T {
  if (result?.type !== "return")
    throw new Error("the mock call did not return a value");
  return result.value;
}

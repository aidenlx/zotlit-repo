import { describe, expect, it } from "vitest";

import type { Keys } from "./fault.ts";
import { FAULT_PAUSE_MS, faultView, searchFault } from "./fault.ts";

const TYPED: Keys = { _tag: "Typed", msSinceKey: 100 };

describe("faultView", () => {
  it("waits only while the person can still be typing the part that the fault names", () => {
    const view = (text: string, keys: Keys = TYPED, focused = true) =>
      faultView(searchFault(text), text, { focused, keys });
    const atEnd = "tag:theory OR ta";
    expect({
      "the last part": view(atEnd),
      "the last word of a fault that names no part": view("year:2015."),
      "a part before more text": view("memory OR tag:x attention")._tag,
      "the last part after a pause": view(atEnd, {
        _tag: "Typed",
        msSinceKey: FAULT_PAUSE_MS,
      })._tag,
      "the last part after Enter": view(atEnd, { _tag: "Idle" })._tag,
      "the last part with no focus": view(atEnd, TYPED, false)._tag,
      "a fault of an older text": faultView(searchFault(atEnd), "tag:theory", {
        focused: true,
        keys: TYPED,
      })._tag,
    }).toEqual({
      "the last part": { _tag: "Waiting", showsIn: FAULT_PAUSE_MS - 100 },
      "the last word of a fault that names no part": {
        _tag: "Waiting",
        showsIn: FAULT_PAUSE_MS - 100,
      },
      "a part before more text": "Shown",
      "the last part after a pause": "Shown",
      "the last part after Enter": "Shown",
      "the last part with no focus": "Shown",
      "a fault of an older text": "None",
    });
  });
});

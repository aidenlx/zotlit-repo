import { describe, expect, it } from "vitest";

import type { OpenEvent, OpenState } from "./open-progress.ts";
import { makeOpens, openStep } from "./open-progress.ts";

const ASKED: OpenState = { kind: "asked" };
const FETCHING: OpenState = {
  kind: "fetching",
  from: "zotlit-cloud",
  received: 65_536,
  total: null,
};
const TAP: OpenEvent = { kind: "tap" };
const BYTES: OpenEvent = {
  kind: "bytes",
  from: "zotlit-cloud",
  added: 65_536,
  total: null,
};

describe("openStep", () => {
  it.each<{
    readonly name: string;
    readonly state: OpenState | null;
    readonly event: OpenEvent;
    readonly next: OpenState;
    readonly act: string;
  }>([
    {
      name: "a tap starts an open",
      state: null,
      event: TAP,
      next: ASKED,
      act: "start",
    },
    {
      name: "a second tap joins the open that runs",
      state: ASKED,
      event: TAP,
      next: ASKED,
      act: "join",
    },
    {
      name: "a file that the device holds reads from it, and a tap joins that read",
      state: ASKED,
      event: { kind: "on-device" },
      next: { kind: "on-device" },
      act: "none",
    },
    {
      name: "a tap while the device reads joins",
      state: { kind: "on-device" },
      event: TAP,
      next: { kind: "on-device" },
      act: "join",
    },
    {
      name: "a tap while bytes arrive joins",
      state: FETCHING,
      event: TAP,
      next: FETCHING,
      act: "join",
    },
    {
      name: "the first bytes make an asked open fetch",
      state: ASKED,
      event: BYTES,
      next: { ...FETCHING, received: 65_536 },
      act: "none",
    },
    {
      name: "more bytes add up",
      state: FETCHING,
      event: BYTES,
      next: { ...FETCHING, received: 131_072 },
      act: "none",
    },
    {
      name: "bytes of a whole download carry its total",
      state: ASKED,
      event: { kind: "bytes", from: "zotero-storage", added: 10, total: 100 },
      next: {
        kind: "fetching",
        from: "zotero-storage",
        received: 10,
        total: 100,
      },
      act: "none",
    },
    {
      name: "the first page drawn opens it",
      state: FETCHING,
      event: { kind: "drawn" },
      next: { kind: "opened" },
      act: "none",
    },
    {
      name: "a first page that waits for its hidden tab opens it",
      state: FETCHING,
      event: { kind: "waits" },
      next: { kind: "opened" },
      act: "none",
    },
    {
      name: "a failure ends it with its reason",
      state: ASKED,
      event: { kind: "failed", reason: "offline" },
      next: { kind: "failed", reason: "offline" },
      act: "none",
    },
    {
      name: "a stop ends it and stops its work",
      state: FETCHING,
      event: { kind: "stop" },
      next: { kind: "stopped" },
      act: "stop",
    },
    {
      name: "a tap after a failure starts again",
      state: { kind: "failed", reason: "offline" },
      event: TAP,
      next: ASKED,
      act: "start",
    },
    {
      name: "a tap after a stop starts again",
      state: { kind: "stopped" },
      event: TAP,
      next: ASKED,
      act: "start",
    },
    {
      name: "bytes after the end change nothing",
      state: { kind: "opened" },
      event: BYTES,
      next: { kind: "opened" },
      act: "none",
    },
    {
      name: "a stop after the end stops nothing",
      state: { kind: "opened" },
      event: { kind: "stop" },
      next: { kind: "opened" },
      act: "none",
    },
  ])("$name", ({ state, event, next, act }) => {
    expect(openStep(state, event)).toEqual({ state: next, act });
  });
});

describe("makeOpens", () => {
  it("wakes the listeners of the paper and of the attachment of an open only, and forgets an open that ended", () => {
    const opens = makeOpens(() => 0);
    const woken: string[] = [];
    opens.subscribeItem("ITEM1", () => woken.push("ITEM1"));
    opens.subscribeItem("ITEM2", () => woken.push("ITEM2"));
    opens.subscribeAttachment("PDF1", () => woken.push("PDF1"));
    const entry = opens.begin(
      { itemKey: "ITEM1", attachmentKey: null },
      "item",
    );
    const asked = opens.itemState("ITEM1");
    opens.link(entry, "PDF1");
    opens.step(entry, BYTES);
    const fetching = opens.attachmentState("PDF1");
    opens.step(entry, { kind: "drawn" });
    expect({
      asked,
      fetching,
      after: [opens.itemState("ITEM1"), opens.attachmentState("PDF1")],
      found: opens.ofItem("ITEM1"),
      woken,
    }).toEqual({
      asked: ASKED,
      fetching: { ...FETCHING, received: 65_536 },
      after: [null, null],
      found: undefined,
      woken: ["ITEM1", "PDF1", "ITEM1", "PDF1", "ITEM1", "PDF1"],
    });
  });
});

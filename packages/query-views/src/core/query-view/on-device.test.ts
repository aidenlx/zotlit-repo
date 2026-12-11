import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { onDeviceLook } from "./on-device.ts";

it("marks each state of a file on the device with the icon and words of the Keep control", () => {
  expect([
    onDeviceLook({ kind: "fetching", percent: 40 }),
    onDeviceLook({ kind: "kept" }),
    onDeviceLook({ kind: "failed", reason: "Not in ZotLit Cloud." }),
  ]).toEqual([
    {
      icon: "arrow-down-to-line",
      label: m.keep_mark_downloading({ percent: 40 }),
    },
    { icon: "circle-check", label: m.keep_mark_kept() },
    { icon: "circle-alert", label: m.keep_mark_stopped() },
  ]);
});

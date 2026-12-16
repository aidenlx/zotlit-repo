import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { onDeviceLook } from "./on-device.ts";

it("marks each state of a file on the device with the icon and words of the Keep control", () => {
  expect([
    onDeviceLook({ kind: "fetching", percent: null }),
    onDeviceLook({ kind: "fetching", percent: 40 }),
    onDeviceLook({ kind: "kept" }),
    onDeviceLook({ kind: "failed", reason: "Not in ZotLit Cloud." }),
  ]).toEqual([
    {
      icon: "arrow-down-to-line",
      label: m.keep_notice_downloading(),
      progress: null,
    },
    {
      icon: "arrow-down-to-line",
      label: m.keep_mark_downloading({ percent: 40 }),
      progress: null,
    },
    { icon: "circle-check", label: m.keep_mark_kept(), progress: null },
    { icon: "circle-alert", label: m.keep_mark_stopped(), progress: null },
  ]);
});

it("marks an open in the icon of a download, with its percent when its size is known and its bytes when it is not", () => {
  expect(
    [
      { received: 0, total: null },
      { received: 420_000, total: null },
      { received: 2_500_000, total: null },
      { received: 2_500_000, total: 10_000_000 },
    ].map((progress) => onDeviceLook({ kind: "opening", ...progress })),
  ).toEqual([
    {
      icon: "arrow-down-to-line",
      label: m.open_mark_opening(),
      progress: null,
    },
    {
      icon: "arrow-down-to-line",
      label: m.open_mark_opening_progress({ progress: "420 KB" }),
      progress: "420 KB",
    },
    {
      icon: "arrow-down-to-line",
      label: m.open_mark_opening_progress({ progress: "2.5 MB" }),
      progress: "2.5 MB",
    },
    {
      icon: "arrow-down-to-line",
      label: m.open_mark_opening_progress({ progress: "25%" }),
      progress: "25%",
    },
  ]);
});

import { expect, it } from "@effect/vitest";

import { noticePresentation } from "./notice.tsx";

it.each([
  ["error", "alert", "circle-alert"],
  ["warning", "status", "triangle-alert"],
  ["info", "status", "info"],
] as const)(
  "selects the announcement and outline icon for %s",
  (tone, role, glyph) => {
    expect(noticePresentation({ tone, variant: "outline" })).toEqual({
      role,
      glyph,
    });
  },
);

it("uses the site's announcement and icon overrides", () => {
  expect(
    noticePresentation({ tone: "error", announce: "status", icon: "info" }),
  ).toEqual({ role: "status", glyph: "info" });
  expect(
    noticePresentation({ announce: "none", variant: "outline", icon: false }),
  ).toEqual({ role: undefined, glyph: false });
});

it("uses status and no icon for a plain notice", () => {
  expect(noticePresentation({})).toEqual({ role: "status", glyph: false });
});

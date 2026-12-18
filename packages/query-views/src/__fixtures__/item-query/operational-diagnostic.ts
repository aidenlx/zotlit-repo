import { expect } from "vitest";

import { instruction } from "@zotlit/config/query-diagnostic";

function checkText(value: unknown) {
  if (typeof value === "string") expect(instruction(value), value).toBe(false);
  else if (value && typeof value === "object")
    for (const child of Object.values(value)) checkText(child);
}

export function expectDescription(value: unknown) {
  expect(value).toMatchObject({ suggestions: [] });
  const { message, report, hint } = value as {
    message: string;
    report: string[];
    hint: string;
  };
  expect(hint).toMatch(/^No correction\./u);
  expect(report).toEqual([message, hint]);
  checkText(value);
}

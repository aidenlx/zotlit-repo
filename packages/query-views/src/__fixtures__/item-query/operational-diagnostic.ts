import { expect } from "vitest";

import { instruction } from "@zotlit/config/query-diagnostic";

export function expectDescription(value: unknown) {
  expect(value).toMatchObject({suggestions: []});
  const {message, report, hint} = value as {message: string; report: string[]; hint: string};
  expect(hint).toMatch(/^No correction\./u);
  expect(report).toEqual([message,hint]);
  function check(field: unknown) {
    if (typeof field === "string") expect(instruction(field), field).toBe(false);
    else if (field && typeof field === "object")
      for (const child of Object.values(field)) check(child);
  }
  check(value);
}

import { expect, it } from "vitest";

import { titleOrKey } from "./item-title.ts";

it.each([
  { fields: { title: "Reading notes" }, shown: "Reading notes" },
  { fields: { caseName: "Roe v. Wade" }, shown: "Roe v. Wade" },
  { fields: { nameOfAct: "Clean Air Act" }, shown: "Clean Air Act" },
  { fields: { subject: "Field trip" }, shown: "Field trip" },
  { fields: { publisher: "Knopf" }, shown: "ABCD2345" },
])("names an item with $fields as $shown", ({ fields, shown }) => {
  expect(titleOrKey({ key: "ABCD2345", fields })).toBe(shown);
});

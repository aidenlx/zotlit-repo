import { expect, it } from "vitest";

import { cleanText } from "#/core/menus/menus.ts";

it.each([
  ["Chinese", "河流保存\n记忆", "河流保存记忆"],
  ["Japanese", "川の\r\nながれ", "川のながれ"],
  ["Korean", "강과\n물", "강과 물"],
  ["English", "river\nbank", "river bank"],
])("copies wrapped lines of %s", (_, selected, copied) => {
  expect(cleanText(selected)).toBe(copied);
});

import { expect, it } from "vitest";

import { copiedText } from "./copied-text.ts";

it("copies the tags of an annotation with no other words", () => {
  const quote = { text: "quote", comment: "note", tags: ["methods"] };
  const tagged = { text: null, comment: null, tags: ["methods", "to read"] };

  expect(copiedText([quote, tagged])).toBe("quote\n\nmethods, to read");
});

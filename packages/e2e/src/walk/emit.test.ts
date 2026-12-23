import { describe, expect, it } from "vitest";

import { indexMessages, stepLine } from "./emit.ts";

const messages = indexMessages({
  welcome_show_steps: "Show steps",
  ok_a: "OK",
  ok_b: "OK",
  count: "{count} items",
});

describe("stepLine", () => {
  it("names a message id when the text belongs to one message, and keeps a literal otherwise", () => {
    expect(
      stepLine(
        { verb: "click", loc: { role: "button", name: "Show steps" } },
        messages,
      ),
    ).toBe(
      'await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });',
    );
    expect(
      stepLine({ verb: "click", loc: { text: "OK", nth: 1 } }, messages),
    ).toBe('await walk.click(run.vaultId, { text: "OK", nth: 1 });');
  });
});

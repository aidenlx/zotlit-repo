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

  it("writes the arguments of keys, typing, commands and files", () => {
    expect(stepLine({ verb: "press", chord: "Ctrl+p" }, messages)).toBe(
      'await walk.press(run.vaultId, "Ctrl+p");',
    );
    expect(
      stepLine(
        { verb: "fill", loc: { placeholder: "Search" }, text: "Doe 2020" },
        messages,
      ),
    ).toBe(
      'await walk.fill(run.vaultId, { placeholder: "Search" }, "Doe 2020");',
    );
    expect(
      stepLine({ verb: "command", id: "zotlit:open-library-view" }, messages),
    ).toBe('await walk.command(run.vaultId, "zotlit:open-library-view");');
    expect(stepLine({ verb: "reload" }, messages)).toBe(
      "await walk.reload(run.vaultId);",
    );
    expect(stepLine({ verb: "open", path: "Books.md" }, messages)).toBe(
      'await walk.open(run.vaultId, "Books.md");',
    );
  });
});

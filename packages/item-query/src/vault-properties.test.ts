import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCE = new URL(".", import.meta.url);

describe("the vault properties", () => {
  it("are named nowhere in ZotLit Query", () => {
    const naming = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
      .filter(
        (path) =>
          /\.(?:ts|json)$/.test(path) &&
          !path.endsWith(".test.ts") &&
          !path.startsWith("__fixtures__"),
      )
      .filter((path) =>
        /vault/i.test(readFileSync(new URL(path, SOURCE), "utf8")),
      );
    expect(
      naming,
      "The plugin answers vault.<name> from the vault, and the Query View plans a vault filter or sort before the engine runs (apps/obsidian/docs/adr/0070-vault-properties-are-answered-outside-zotlit-query.md).",
    ).toEqual([]);
  });
});

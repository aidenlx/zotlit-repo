import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

import { exportDestinationLocation } from "./destination.ts";

const homePath = resolve("researcher");
const vaultPath = join(homePath, "Thesis");
const context = { vaultPath, homePath };

describe("export destination display", () => {
  it("keeps a sibling vault outside the current vault", () => {
    expect(
      exportDestinationLocation(
        join(`${vaultPath}-archive`, "Chapter 3.docx"),
        context,
      ),
    ).toEqual({
      kind: "external",
      path: join("~", "Thesis-archive", "Chapter 3.docx"),
    });
  });

  it("resolves parent segments before deciding whether the destination is in the vault", () => {
    const destination = `${vaultPath}${sep}..${sep}Documents${sep}Chapter 3.docx`;
    expect(exportDestinationLocation(destination, context)).toEqual({
      kind: "external",
      path: join("~", "Documents", "Chapter 3.docx"),
    });
  });
});

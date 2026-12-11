import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { MemoryVault } from "./__fixtures__/obsidian-vault.ts";

import { attachmentFolderPath } from "#attachment-folder.ts";
import { layerVaultFrom } from "#obsidian-vault.ts";

const NOTE_PATH = "Literature/Smith 2024.md";

function vaultWithNote(location: string): MemoryVault {
  const vault = new MemoryVault();
  vault.attachmentFolderPath = location;
  const root = vault.addFolder("/");
  const literature = vault.addFolder("Literature");
  literature.parent = root;
  const note = vault.add(NOTE_PATH);
  note.parent = literature;
  return vault;
}

const folderOf = (vault: MemoryVault, folderPath: string | null = null) =>
  attachmentFolderPath(folderPath, NOTE_PATH).pipe(
    Effect.provide(layerVaultFrom(vault)),
  );

it.effect.each<[location: string, folder: string]>([
  ["/", "/"],
  ["./", "Literature"],
  ["./images", "Literature/images"],
  ["Attachments/Zotero", "Attachments/Zotero"],
])(
  "gives the folder of Obsidian's attachment location %s without creating it",
  ([location, folder]) =>
    Effect.gen(function* () {
      const vault = vaultWithNote(location);
      const before = [...vault.folders.keys()];
      const found = yield* folderOf(vault);
      expect(found).toBe(folder);
      expect([...vault.folders.keys()]).toEqual(before);
    }),
);

it.effect("takes the spelling of a folder that the vault holds", () =>
  Effect.gen(function* () {
    const vault = vaultWithNote("attachments");
    vault.addFolder("Attachments");
    const found = yield* folderOf(vault);
    expect(found).toBe("Attachments");
  }),
);

it.effect("uses the vault root when the location names a file", () =>
  Effect.gen(function* () {
    const vault = vaultWithNote("blocker.txt");
    vault.add("blocker.txt");
    const found = yield* folderOf(vault);
    expect(found).toBe("/");
  }),
);

it.effect("puts the subfolder at the vault root for a note not yet saved", () =>
  Effect.gen(function* () {
    const vault = vaultWithNote("./images");
    vault.remove(NOTE_PATH);
    const found = yield* folderOf(vault);
    expect(found).toBe("images");
  }),
);

it.effect("uses the folder that ZotLit names over Obsidian's location", () =>
  Effect.gen(function* () {
    const vault = vaultWithNote("./images");
    const found = yield* folderOf(vault, "Zotero/");
    expect(found).toBe("Zotero");
  }),
);

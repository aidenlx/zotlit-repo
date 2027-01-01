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

const folderOf = (
  vault: MemoryVault,
  {
    folderPath = null,
    notePath = NOTE_PATH,
  }: { folderPath?: string | null; notePath?: string } = {},
) =>
  attachmentFolderPath(folderPath, notePath).pipe(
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

it.effect.each<[location: string, notePath: string, folder: string]>([
  [".", NOTE_PATH, "Literature"],
  ["./", NOTE_PATH, "Literature"],
  ["./images", NOTE_PATH, "Literature/images"],
  ["./images", "literature/Smith 2024.md", "Literature/images"],
  ["./", "Smith 2024.md", "/"],
  ["./images", "Smith 2024.md", "images"],
])(
  "resolves the attachment location %s from the path %s of a note not yet saved",
  ([location, notePath, folder]) =>
    Effect.gen(function* () {
      const vault = new MemoryVault();
      vault.attachmentFolderPath = location;
      vault.addFolder("Literature");
      const found = yield* folderOf(vault, { notePath });
      expect(found).toBe(folder);
    }),
);

it.effect("uses the folder that ZotLit names over Obsidian's location", () =>
  Effect.gen(function* () {
    const vault = vaultWithNote("./images");
    const found = yield* folderOf(vault, { folderPath: "Zotero/" });
    expect(found).toBe("Zotero");
  }),
);

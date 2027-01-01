import { it } from "@effect/vitest";
import { Effect } from "effect";
import { pathToFileURL } from "node:url";
import { describe, expect } from "vitest";

import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { obsidianLinks } from "@zotlit/obsidian-kit/__fixtures__/obsidian-links.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";

import { fileUrlLink, vaultPathLinker } from "./markdown-link.ts";

const ASCII = Array.from({ length: 127 }, (_, i) => String.fromCharCode(i + 1));

const NAMES = [
  ...ASCII.filter((char) => char !== "/"),
  "Müller 文献 🙂",
  "50%20 done",
  "./a/../b/c",
];

describe("fileUrlLink", () => {
  it.each([
    { root: "/Users//me/", windows: false },
    { root: "C:\\Users\\me\\", windows: true },
    { root: "D:/Zotero/", windows: true },
    { root: "\\\\server\\share\\", windows: true },
  ])(
    "links a file below $root to the URL that Node gives",
    ({ root, windows }) => {
      for (const name of NAMES) {
        const path = `${root}a${name}b.pdf`;
        expect(fileUrlLink(path, "PDF")()).toBe(
          `[PDF](${pathToFileURL(path, { windows }).href})`,
        );
      }
    },
  );
});

describe("vaultPathLinker", () => {
  it.effect.each([
    { format: "shortest", others: [], link: "[[a.png]]" },
    {
      format: "shortest",
      others: ["Other/A.png"],
      link: "[[Assets/a.png]]",
    },
    { format: "relative", others: [], link: "[[../Assets/a.png]]" },
    { format: "absolute", others: [], link: "[[Assets/a.png]]" },
  ] as const)(
    "gives a file the link $link in the format $format beside $others, before the vault holds the file and after",
    ({ format, others, link }) => {
      const vault = new MemoryVault();
      vault.newLinkFormat = format;
      vault.addFolder("Assets");
      for (const path of others) vault.add(path);
      const { generateMarkdownLink, getFirstLinkpathDest } =
        obsidianLinks(vault);
      return Effect.gen(function* () {
        const linkTo = yield* vaultPathLinker;
        const links = () =>
          ["Assets/a.png", "assets/a.png"].map((path) =>
            linkTo(path, "Notes/A.md"),
          );

        const before = links();
        vault.add("Assets/a.png");

        expect(before).toEqual([link, link]);
        expect(links()).toEqual(before);
      }).pipe(
        Effect.provide(
          layerHost({
            vault,
            fileManager: Object.assign(new MemoryFileManager(), {
              generateMarkdownLink,
            }),
            metadataCache: Object.assign(new MemoryMetadataCache(), {
              getFirstLinkpathDest,
            }),
          }),
        ),
      );
    },
  );
});

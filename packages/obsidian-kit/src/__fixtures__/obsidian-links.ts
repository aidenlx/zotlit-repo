import type { TFile } from "obsidian";

import { basename, dirname } from "@zotlit/plugin-kernel/vault-path.ts";

import type { MemoryVault } from "./obsidian-vault.ts";

/** Wikilinks to files that are not notes, as `fileToLinktext` and `getLinkpathDest` of Obsidian 1.16.2 make and read them. */
export function obsidianLinks(vault: MemoryVault) {
  const destinations = (linkpath: string): TFile[] => {
    const wanted = linkpath.toLowerCase();
    const sameName = [...vault.files.values()].filter(
      ({ path }) => basename(path).toLowerCase() === basename(wanted),
    );
    const exact = sameName.find(({ path }) => path.toLowerCase() === wanted);
    return exact
      ? [exact]
      : sameName.filter(({ path }) => path.toLowerCase().endsWith(wanted));
  };
  const linktext = (file: TFile, sourcePath: string): string => {
    switch (vault.newLinkFormat) {
      case "absolute":
        return file.path;
      case "relative": {
        let up = "";
        let folder = dirname(sourcePath);
        while (folder !== "." && !file.path.startsWith(`${folder}/`)) {
          up += "../";
          folder = dirname(folder);
        }
        return folder === "."
          ? up + file.path
          : up + file.path.slice(folder.length + 1);
      }
      case "shortest": {
        const name = basename(file.path);
        const [first, ...others] = destinations(name);
        return first === file && others.length === 0 ? name : file.path;
      }
    }
  };
  return {
    generateMarkdownLink: (
      ...[file, sourcePath, subpath = "", alias]: [
        TFile,
        string,
        string?,
        string?,
      ]
    ): string =>
      `[[${linktext(file, sourcePath)}${subpath}${alias ? `|${alias}` : ""}]]`,
    getFirstLinkpathDest: (linkpath: string): TFile | null =>
      destinations(linkpath)[0] ?? null,
  };
}

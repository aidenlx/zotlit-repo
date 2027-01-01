import type { TFile } from "obsidian";

import { basename, dirname } from "@zotlit/plugin-kernel/vault-path.ts";

import type { LinkFormat } from "#obsidian-vault.ts";

export function obsidianLinks(vault: {
  readonly files: ReadonlyMap<string, TFile>;
  readonly newLinkFormat: LinkFormat;
}) {
  const getLinkpathDest = (linkpath: string): TFile[] => {
    const files = filesAt(linkpath.toLowerCase());
    return files.length > 0 ? files : filesAt(`${linkpath}.md`.toLowerCase());
  };
  const filesAt = (wanted: string): TFile[] => {
    const sameName = [...vault.files.values()].filter(
      ({ path }) => basename(path).toLowerCase() === basename(wanted),
    );
    const exact = sameName.find(({ path }) => path.toLowerCase() === wanted);
    return exact
      ? [exact]
      : sameName.filter(({ path }) => path.toLowerCase().endsWith(wanted));
  };
  const fileToLinktext = (file: TFile, sourcePath: string): string => {
    const path = file.path.replace(/\.md$/, "");
    switch (vault.newLinkFormat) {
      case "absolute":
        return path;
      case "relative": {
        let up = "";
        let folder = dirname(sourcePath);
        while (folder !== "." && !path.startsWith(`${folder}/`)) {
          up += "../";
          folder = dirname(folder);
        }
        return folder === "." ? up + path : up + path.slice(folder.length + 1);
      }
      case "shortest": {
        const name = basename(path);
        const [first, ...others] = getLinkpathDest(name);
        return first === file && others.length === 0 ? name : path;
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
    ): string => {
      const own = file.path === sourcePath && subpath !== "";
      const link = own ? subpath : fileToLinktext(file, sourcePath) + subpath;
      return `[[${link}${alias ? `|${alias}` : ""}]]`;
    },
    getFirstLinkpathDest: (linkpath: string): TFile | null =>
      getLinkpathDest(linkpath)[0] ?? null,
  };
}

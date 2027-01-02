import { Effect } from "effect";
import { TFile } from "obsidian";

import type { TemplateLink } from "@zotlit/db";
import { markdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MarkdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { basename } from "@zotlit/plugin-kernel/vault-path.ts";

const WINDOWS_ROOT = /^(?:[A-Za-z]:[\\/]|\\\\)/;
/** What Node's `pathToFileURL` escapes and the URL parser keeps, drops or reads as syntax. */
const LEFT_BY_URL_PARSER = /[%\\\n\r\t?#[\]^|~]/g;

export function fileUrl(absPath: string): string {
  const slashed = WINDOWS_ROOT.test(absPath)
    ? absPath.replaceAll("\\", "/")
    : absPath;
  const path = slashed
    .replaceAll(/\/+/g, "/")
    .replace(/^\//, "")
    .replaceAll(
      LEFT_BY_URL_PARSER,
      (char) =>
        `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
    );
  const root = absPath.startsWith("\\\\") ? "file://" : "file:///";
  return new URL(`${root}${path}`).href;
}

export function fileUrlLink(
  absPath: string,
  defaultAlias: string,
  defaultSubpath = "",
): TemplateLink {
  const href = fileUrl(absPath);
  return (alias = defaultAlias, subpath = defaultSubpath) =>
    `[${alias}](${href}${subpath})`;
}

export type VaultPathLinker = Effect.Success<typeof vaultPathLinker>;

export const vaultPathLinker = Effect.gen(function* () {
  const link = yield* markdownLinker;
  const context = yield* Effect.context<MetadataCache | Vault>();
  const run = Effect.runSyncWith(context);
  const fileAt = Effect.fnUntraced(function* (path: string) {
    const vault = yield* Vault;
    const heldPath = yield* vault.underHeldParent(path);
    const held = yield* vault.getFileByPath(heldPath);
    return held ?? (yield* fileToCome(heldPath));
  });
  return (
    path: string,
    ...rest: [sourcePath: string, options?: Parameters<MarkdownLinker>[2]]
  ): string => {
    const [sourcePath, options] = rest;
    // Obsidian compares these paths, and links a heading of the note itself by the heading alone.
    const headingOfItself = path === sourcePath && !!options?.subpath;
    const file = headingOfItself ? syntheticFile(path) : run(fileAt(path));
    return link(file, ...rest);
  };
});

/**
 * In the format "shortest", Obsidian gives the name alone only for the file
 * object that its vault holds. It writes any other object by its path.
 */
const fileToCome = Effect.fnUntraced(function* (path: string) {
  const format = yield* (yield* Vault).newLinkFormat;
  if (format !== "shortest") return syntheticFile(path);
  const name = basename(path);
  const otherFile = yield* (yield* MetadataCache).firstLinkpathDest(name, "");
  return syntheticFile(otherFile ? path : name);
});

/**
 * A path-only file, to generate a link to a file before the vault indexes it. Use
 * it only for link generation.
 */
export function syntheticFile(filePath: string): TFile {
  const slash = filePath.lastIndexOf("/");
  const name = slash === -1 ? filePath : filePath.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const hasExt = dot > 0 && dot < name.length - 1;
  // oxlint-disable-next-line obsidianmd/no-tfile-tfolder-cast -- builds a path-only stand-in, not a vault lookup
  return Object.assign(Object.create(TFile.prototype) as TFile, {
    path: filePath,
    name,
    basename: hasExt ? name.slice(0, dot) : name,
    extension: hasExt ? name.slice(dot + 1).toLowerCase() : "",
  });
}

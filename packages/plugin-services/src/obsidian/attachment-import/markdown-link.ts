import { TFile } from "obsidian";

import type { TemplateLink } from "@zotlit/db";

const WINDOWS_ROOT = /^(?:[A-Za-z]:[\\/]|\\\\)/;
/** What Node's `pathToFileURL` escapes and the URL parser keeps, drops or reads as syntax. */
const LEFT_BY_URL_PARSER = /[%\\\n\r\t?#[\]^|~]/g;

function fileUrl(absPath: string): string {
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

/**
 * A path-only file, to generate a link to an attachment before the vault indexes
 * it. Use it only for link generation.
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

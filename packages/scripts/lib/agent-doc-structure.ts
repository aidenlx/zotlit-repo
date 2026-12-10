import { posix } from "node:path";

import { regex } from "@zotlit/config/regex";

export const CLAUDE_IMPORT = "@AGENTS.md\n";

export function checkClaudeImports(
  tracked: readonly string[],
  read: (path: string) => string,
): string[] {
  const files = new Set(tracked);
  const problems: string[] = [];
  for (const path of tracked) {
    const name = posix.basename(path);
    const dir = posix.dirname(path);
    const sibling = (file: string) =>
      dir === "." ? file : posix.join(dir, file);
    if (name === "AGENTS.md") {
      const claude = sibling("CLAUDE.md");
      if (!files.has(claude))
        problems.push(
          `${path} has no sibling CLAUDE.md: add ${claude} that holds only the line @AGENTS.md, so Claude sessions load the guide.`,
        );
      else if (read(claude) !== CLAUDE_IMPORT)
        problems.push(
          `${claude} must hold only the line @AGENTS.md: put its instructions in ${path}.`,
        );
    } else if (name === "CLAUDE.md" && !files.has(sibling("AGENTS.md"))) {
      problems.push(
        `${path} has no sibling AGENTS.md: move its instructions to ${sibling("AGENTS.md")} and keep only the line @AGENTS.md in ${path}.`,
      );
    }
  }
  return problems;
}

const MAP_LINK = regex(
  "\\]\\((?:\\./)?(?<target>[^)\\s#]+)(?:#[^)]*)?\\)",
  "g",
);

export function checkGlossaryMap(
  mapText: string,
  tracked: readonly string[],
): string[] {
  const linked = new Set(
    [...mapText.matchAll(MAP_LINK)]
      .map((match) => match.groups?.target)
      .filter((target) => target !== undefined)
      .map((target) => posix.normalize(target))
      .filter((target) => posix.basename(target) === "GLOSSARY.md"),
  );
  const glossaries = new Set(
    tracked.filter((path) => posix.basename(path) === "GLOSSARY.md"),
  );
  return [
    ...[...glossaries]
      .filter((path) => !linked.has(path))
      .map(
        (path) =>
          `${path} is a glossary that GLOSSARY-MAP.md does not link: add its context to GLOSSARY-MAP.md.`,
      ),
    ...[...linked]
      .filter((path) => !glossaries.has(path))
      .map(
        (path) =>
          `GLOSSARY-MAP.md links ${path}, which is not a tracked glossary: link the glossary that holds the context, or remove the entry.`,
      ),
  ];
}

const ADR_NAME = regex("^(?<number>\\d{4})-[a-z0-9-]+\\.md$");

export function checkAdrNames(tracked: readonly string[]): string[] {
  const problems: string[] = [];
  const numbers = new Map<string, string>();
  for (const path of tracked) {
    const dir = posix.dirname(path);
    if (dir !== "docs/adr" && !dir.endsWith("/docs/adr")) continue;
    const name = posix.basename(path);
    const number = ADR_NAME.exec(name)?.groups.number;
    if (number === undefined) {
      problems.push(
        `${path}: name an ADR NNNN-kebab-case-title.md, with the next free four-digit number of ${dir}.`,
      );
      continue;
    }
    const key = `${dir}/${number}`;
    const first = numbers.get(key);
    if (first === undefined) numbers.set(key, path);
    else
      problems.push(
        `${path} has the number ${number} of ${first}: give it the next free number of ${dir}.`,
      );
  }
  return problems;
}

export interface IndexEntry {
  readonly mode: string;
  readonly path: string;
}

export function checkNoSubmodules(entries: readonly IndexEntry[]): string[] {
  return entries.flatMap(({ mode, path }) => {
    if (path === ".gitmodules")
      return [
        ".gitmodules: the repository has no submodules (ADR 0082). Vendor upstream files with packages/scripts/scripts/vendor-upstream.ts.",
      ];
    if (mode === "160000")
      return [
        `${path} is a submodule (ADR 0082): vendor its files with packages/scripts/scripts/vendor-upstream.ts instead.`,
      ];
    return [];
  });
}

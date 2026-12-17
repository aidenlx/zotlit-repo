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

const FEATURE_MAP = ".agents/skills/verify-zotlit-plugin/features";

const FEATURE_TOOLS = ["mise run walk", "pnpm e2e:mobile"] as const;

const featureSections = (tool: (typeof FEATURE_TOOLS)[number]) => [
  "Sub-features",
  "How to get to it (user POV)",
  `Driving it with ${tool}`,
  "Gotchas",
];

const FENCE_LINE = regex("^\\s*(?:```|~~~)");

export function checkFeatureRecipes(
  tracked: readonly string[],
  read: (path: string) => string,
): string[] {
  const index = `${FEATURE_MAP}/README.md`;
  const recipes = tracked.filter(
    (path) =>
      posix.dirname(path) === FEATURE_MAP &&
      path.endsWith(".md") &&
      path !== index,
  );
  if (recipes.length === 0) return [];
  const listed = new Set(
    [...(tracked.includes(index) ? read(index) : "").matchAll(MAP_LINK)]
      .map((match) => match.groups?.target)
      .filter((target) => target !== undefined)
      .map((target) => posix.join(FEATURE_MAP, target)),
  );
  const allowed = FEATURE_TOOLS.map((tool) => featureSections(tool).join("\n"));
  const expected = featureSections(FEATURE_TOOLS[0])
    .map((title) => `"${title}"`)
    .join(", ");
  const otherTools = FEATURE_TOOLS.slice(1)
    .map((tool) => `"Driving it with ${tool}"`)
    .join(" or ");
  const problems: string[] = [];
  for (const path of recipes) {
    if (!listed.has(path))
      problems.push(
        `${path} is a feature recipe that ${index} does not list: add a line that links it under "Features" in ${index}.`,
      );
    let fenced = false;
    const lines = read(path)
      .split("\n")
      .filter((line) => {
        if (FENCE_LINE.test(line)) {
          fenced = !fenced;
          return false;
        }
        return !fenced && line.trim() !== "";
      });
    const [title = "", opening = ""] = lines;
    if (!title.startsWith("# ") || opening.startsWith("#"))
      problems.push(
        `${path}: start the recipe with an H1 title and then one paragraph that says what the user does.`,
      );
    const sections = lines
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).trim());
    if (!allowed.includes(sections.join("\n")))
      problems.push(
        `${path}: give the recipe the H2 sections ${expected}, in this order and no others (${otherTools} for a recipe of that tool); it has ${sections.map((section) => `"${section}"`).join(", ") || "none"}.`,
      );
  }
  return problems;
}

const ADR_NAME = regex("^(?<number>\\d{4})-[a-z0-9-]+\\.md$");

/** The last ADR of each directory. The list only shrinks: new reasons go into pull requests. */
const LAST_ADR: Readonly<Record<string, number>> = {
  "docs/adr": 140,
  "apps/obsidian/docs/adr": 90,
};

export function checkNoNewAdrs(tracked: readonly string[]): string[] {
  const seen = new Set<string>();
  return tracked.flatMap((path) => {
    const dir = posix.dirname(path);
    if (dir !== "docs/adr" && !dir.endsWith("/docs/adr")) return [];
    const number = ADR_NAME.exec(posix.basename(path))?.groups.number;
    const key = `${dir}/${number}`;
    const kept =
      number !== undefined &&
      Number(number) <= (LAST_ADR[dir] ?? 0) &&
      !seen.has(key);
    seen.add(key);
    return kept
      ? []
      : [
          `${path} is a new ADR, and this repository takes no new ADR. Turn a rule that a check can hold into a type, a lint or a test, and write the reason in the Why section of the pull request. A decision across repositories gets its ADR in ZotLit Home.`,
        ];
  });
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

import { posix } from "node:path";

import { regex } from "@zotlit/config/regex";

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

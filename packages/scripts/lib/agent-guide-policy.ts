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

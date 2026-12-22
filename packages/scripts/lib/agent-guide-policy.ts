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

const POLICY_FILE = regex("^(?<owner>(?:.+/)?)policies/.+\\.md$");

function policyLinks(standards: string): string[] {
  const list = standards.split(/^## Policies$/mu)[1]?.split(/^## /mu)[0] ?? "";
  return [...list.matchAll(MAP_LINK)]
    .map((match) => match.groups?.target)
    .filter((target) => target !== undefined);
}

export function checkPolicyLists(
  tracked: readonly string[],
  read: (path: string) => string,
): string[] {
  const files = new Set(tracked);
  const policies = Map.groupBy(
    tracked.filter((path) => POLICY_FILE.test(path)),
    (path) =>
      `${POLICY_FILE.exec(path)?.groups.owner ?? ""}CODING_STANDARDS.md`,
  );
  return [...policies]
    .filter(([standards]) => files.has(standards))
    .flatMap(([standards, paths]) => {
      const listed = new Set(
        policyLinks(read(standards)).map((target) =>
          posix.join(posix.dirname(standards), target),
        ),
      );
      return paths
        .filter((path) => !listed.has(path))
        .map(
          (path) =>
            `${path} is a policy that ${standards} does not list: add a line that links it under "Policies" in ${standards}.`,
        );
    });
}

#!/usr/bin/env node
import type { SkillLockEntry } from "#agent-guide-size";
import { readFileSync, readlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { $ } from "zx";

import {
  checkDocReferences,
  DOC_REFERENCE_BASELINE,
  headingAnchors,
  trackedTree,
} from "#agent-doc-refs";
import {
  checkAdrNames,
  checkClaudeImports,
  checkGlossaryMap,
  checkNoSubmodules,
} from "#agent-doc-structure";
import { isAgentDoc } from "#agent-docs";
import {
  checkGuide,
  checkSkill,
  coversSkill,
  GUIDE_BASELINE,
  SKILL_CEILINGS,
} from "#agent-guide-size";
import { getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);
const guides = (
  await $({ cwd: root, quiet: true })`git ls-files -- ${":(glob)**/AGENTS.md"}`
).stdout
  .split("\n")
  .filter(Boolean);

const failures: string[] = [];
for (const path of Object.keys(GUIDE_BASELINE)) {
  if (!guides.includes(path))
    failures.push(
      `${path} is in GUIDE_BASELINE but is not a tracked guide: remove it from GUIDE_BASELINE.`,
    );
}
for (const path of guides) {
  const text = await readFile(join(root, path), "utf8");
  const result = checkGuide(path, text, GUIDE_BASELINE[path]);
  if (!result.ok) failures.push(result.message);
  else if (result.note) console.log(result.note);
}

const lock = (
  JSON.parse(await readFile(join(root, "skills-lock.json"), "utf8")) as {
    skills: Record<string, SkillLockEntry>;
  }
).skills;
const skills = (
  await $({
    cwd: root,
    quiet: true,
  })`git ls-files -- ${":(glob).agents/skills/*/SKILL.md"}`
).stdout
  .split("\n")
  .filter(Boolean)
  .flatMap((path) => {
    const name = path.split("/")[2];
    return name !== undefined && coversSkill(name, lock)
      ? [{ path, name }]
      : [];
  });

for (const name of Object.keys(SKILL_CEILINGS)) {
  if (!skills.some((skill) => skill.name === name))
    failures.push(
      `${name} is in SKILL_CEILINGS but is not a tracked skill that this repository edits: remove it from SKILL_CEILINGS.`,
    );
}
for (const { path, name } of skills) {
  const text = await readFile(join(root, path), "utf8");
  const result = checkSkill(path, text, SKILL_CEILINGS[name]);
  if (!result.ok) failures.push(result.message);
  else if (result.note) console.log(result.note);
}

const index = (await $({ cwd: root, quiet: true })`git ls-files -s`).stdout
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [meta = "", path = ""] = line.split("\t");
    return { mode: meta.split(" ")[0] ?? "", path };
  });
const tracked = index.map(({ path }) => path);
const readText = (path: string) => readFileSync(join(root, path), "utf8");
const links = new Map(
  index
    .filter(({ mode }) => mode === "120000")
    .map(({ path }) => [
      path,
      posix.normalize(
        posix.join(posix.dirname(path), readlinkSync(join(root, path))),
      ),
    ]),
);
const anchors = new Map<string, ReadonlySet<string>>();
const source = {
  tree: trackedTree(tracked, links),
  anchors: (path: string) => {
    const found = anchors.get(path) ?? headingAnchors(readText(path));
    anchors.set(path, found);
    return found;
  },
};
const docs = tracked.filter((path) => {
  if (!isAgentDoc(path) || links.has(path)) return false;
  const skill = path.startsWith(".agents/skills/")
    ? path.split("/")[2]
    : undefined;
  return skill === undefined || coversSkill(skill, lock);
});
const references = docs.flatMap((path) =>
  checkDocReferences(path, readText(path), source),
);
const candidates = [
  ...new Set(
    references.flatMap(({ candidates }) =>
      candidates.flatMap((path) => [path, `${path}/`]),
    ),
  ),
];
const ignored = new Set(
  (
    await $({
      cwd: root,
      quiet: true,
      input: candidates.join("\n"),
    })`git check-ignore --no-index --stdin`.nothrow()
  ).stdout
    .split("\n")
    .filter(Boolean),
);
const broken = references.filter(
  ({ candidates }) =>
    !candidates.some((path) => ignored.has(path) || ignored.has(`${path}/`)),
);
for (const { key, message } of broken) {
  if (!DOC_REFERENCE_BASELINE.has(key))
    failures.push(
      `${message} Point it at the tracked file or heading that holds the fact, or remove the reference.`,
    );
}
const brokenKeys = new Set(broken.map(({ key }) => key));
for (const key of DOC_REFERENCE_BASELINE) {
  if (!brokenKeys.has(key))
    failures.push(
      `${key} resolves now or is gone: remove it from DOC_REFERENCE_BASELINE in packages/scripts/lib/agent-doc-refs.ts.`,
    );
}

failures.push(
  ...checkClaudeImports(tracked, readText),
  ...checkGlossaryMap(readText("GLOSSARY-MAP.md"), tracked),
  ...checkAdrNames(tracked),
  ...checkNoSubmodules(index),
);

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `check-agent-guides: ${guides.length} guides and ${skills.length} skills, none above its limit, baseline or ceiling; ${docs.length} agent docs, no broken link or path outside DOC_REFERENCE_BASELINE.`,
  );
}

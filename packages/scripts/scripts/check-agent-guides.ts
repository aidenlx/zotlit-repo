#!/usr/bin/env node
import type { SkillLockEntry } from "#agent-guide-size";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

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

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `check-agent-guides: ${guides.length} guides and ${skills.length} skills, none above its limit, baseline or ceiling.`,
  );
}

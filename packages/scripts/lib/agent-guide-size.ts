import { regex } from "arkregex";

export interface GuideCount {
  lines: number;
  words: number;
}

export const SKILL_LIMIT = 1200;

export const SKILL_CEILINGS: Readonly<Record<string, number>> = {
  "ask-matt": 2000,
  "be-ambitious": 2000,
  "code-review": 1900,
  "diagnosing-bugs": 1600,
};

export const UPSTREAM_SKILLS: ReadonlySet<string> = new Set([
  "codebase-design",
  "grilling",
  "handoff",
  "research",
  "setup-matt-pocock-skills",
  "teach",
  "wayfinder",
  "wizard",
]);

export interface SkillLockEntry {
  computedHash?: string;
}

export function coversSkill(
  name: string,
  lock: Readonly<Record<string, SkillLockEntry>>,
): boolean {
  if (UPSTREAM_SKILLS.has(name)) return false;
  const entry = lock[name];
  return !entry || !entry.computedHash;
}

const BLOCK_START = regex(
  "^<!--\\s*(?:BEGIN:(?<upper>[\\w-]+)|(?<lower>[\\w-]+):start)\\s*-->$",
);
const WHITESPACE = regex("\\s+");
const BLOCK_END = regex(
  "^<!--\\s*(?:END:(?<upper>[\\w-]+)|(?<lower>[\\w-]+):end)\\s*-->$",
);

export function countGuide(text: string): GuideCount {
  let open:
    | { line: number; marker: string; upper?: string; lower?: string }
    | undefined;
  let lines = 0;
  let words = 0;
  const all = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  for (const [index, line] of all.entries()) {
    const trimmed = line.trim();
    const start = open ? undefined : BLOCK_START.exec(trimmed);
    if (start) {
      const { upper, lower } = start.groups;
      open = { line: index + 1, marker: trimmed, upper, lower };
      continue;
    }
    if (open) {
      const end = BLOCK_END.exec(trimmed)?.groups;
      if (end && end.upper === open.upper && end.lower === open.lower)
        open = undefined;
      continue;
    }
    lines += 1;
    words += trimmed.split(WHITESPACE).filter(Boolean).length;
  }
  if (open) {
    throw new Error(
      `line ${open.line}: ${open.marker} has no end marker, so the generated block does not close.`,
    );
  }
  return { lines, words };
}

export type GuideCheck =
  | { ok: true; note?: string }
  | { ok: false; message: string };

const number = (value: number) => value.toLocaleString("en-US");
const SKILL_REMEDY =
  "Generated blocks do not count. Move long, rarely needed material to a sibling file that SKILL.md links, and keep in SKILL.md what every run needs.";

export function checkSkill(
  path: string,
  text: string,
  ceiling: number | undefined,
): GuideCheck {
  let words: number;
  try {
    words = countGuide(text).words;
  } catch (error) {
    return { ok: false, message: `${path}: ${(error as Error).message}` };
  }
  const allowed = Math.max(SKILL_LIMIT, ceiling ?? 0);
  if (words > allowed) {
    const problem =
      ceiling !== undefined && ceiling > SKILL_LIMIT
        ? `${number(words)} words, above its ceiling of ${number(ceiling)} words in SKILL_CEILINGS (the limit for a skill is ${number(SKILL_LIMIT)} words)`
        : `${number(words)} words, above the limit of ${number(SKILL_LIMIT)} words for a skill`;
    return { ok: false, message: `${path}: ${problem}. ${SKILL_REMEDY}` };
  }
  if (ceiling !== undefined && words <= SKILL_LIMIT) {
    return {
      ok: true,
      note: `${path} is now under the limit for a skill: remove it from SKILL_CEILINGS in packages/scripts/lib/agent-guide-size.ts.`,
    };
  }
  return { ok: true };
}

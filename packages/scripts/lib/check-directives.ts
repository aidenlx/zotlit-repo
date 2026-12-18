import { resolve } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import {
  getLeadingCommentRanges,
  getTrailingCommentRanges,
} from "typescript/ast";

import { regex } from "@zotlit/config/regex";

import type { Finding } from "./secret-rules.ts";

/**
 * The comments that turn a finding of zotlit-check off. A reason after " -- "
 * is required on each disable, a directive that turns off no finding is an
 * error, and so is a rule name that the check does not know.
 *
 *     // zotlit-check-disable-next-line <rule>[, <rule>] -- <reason>
 *     /* zotlit-check-disable <rule>[, <rule>] -- <reason> *\/
 *     /* zotlit-check-enable <rule>[, <rule>] *\/
 */
export const DIRECTIVE_RULE = "directive";

const PREFIX = "zotlit-check-";
const DIRECTIVE = regex("^zotlit-check-(?<verb>[a-z-]+)(?<rest>[^]*)$", "u");
/** The " -- " between the rules and the reason. */
const REASON = /(?:^|\s)--(?:\s|$)/u;
const VERBS = new Set(["disable-next-line", "disable", "enable"]);

interface Directive {
  readonly verb: string;
  readonly rules: readonly string[];
  readonly pos: number;
  readonly end: number;
  /** 1-based line of the comment's end. */
  readonly endLine: number;
}

function comments(source: SourceFile): { pos: number; end: number }[] {
  const { text } = source;
  const positions = new Set<number>([0]);
  const visit = (node: Node) => {
    positions.add(node.pos);
    positions.add(node.end);
    node.forEachChild(visit);
  };
  source.forEachChild(visit);
  const found = new Map<number, { pos: number; end: number }>();
  for (const at of positions)
    for (const range of [
      ...(getLeadingCommentRanges(text, at) ?? []),
      ...(getTrailingCommentRanges(text, at) ?? []),
    ])
      found.set(range.pos, { pos: range.pos, end: range.end });
  return [...found.values()].toSorted((a, b) => a.pos - b.pos);
}

function body(text: string): string {
  return text.startsWith("//")
    ? text.slice(2).trim()
    : text
        .slice(2, -2)
        .replaceAll(/^\s*\*?/gmu, " ")
        .trim();
}

/**
 * Drops each finding that a directive of the file turns off, and adds a
 * finding for each directive that is malformed, names an unknown rule or
 * turns off nothing.
 */
export function applyDirectives(
  source: SourceFile,
  findings: readonly Finding[],
  rules: ReadonlySet<string>,
): Finding[] {
  if (!source.text.includes(PREFIX)) return [...findings];
  const file = resolve(source.fileName);
  const problems: Finding[] = [];
  const problem = (pos: number, message: string) => {
    const { line, character } = source.getLineAndCharacterOfPosition(pos);
    problems.push({
      file,
      pos,
      line: line + 1,
      column: character + 1,
      rule: DIRECTIVE_RULE,
      message,
    });
  };
  const directives: Directive[] = [];
  for (const { pos, end } of comments(source)) {
    const text = body(source.text.slice(pos, end));
    if (!text.startsWith(PREFIX)) continue;
    const match = DIRECTIVE.exec(text);
    const verb = match?.groups?.verb ?? "";
    if (
      !match ||
      !VERBS.has(verb) ||
      !/^(?:\s|$)/u.test(match.groups?.rest ?? "")
    ) {
      problem(
        pos,
        `Write a directive as zotlit-check-disable-next-line, zotlit-check-disable or zotlit-check-enable: ${text}`,
      );
      continue;
    }
    const rest = match.groups?.rest ?? "";
    const split = REASON.exec(rest);
    const names = (split ? rest.slice(0, split.index) : rest)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const reason = split
      ? rest.slice(split.index + split[0].length).trim()
      : "";
    if (names.length === 0) {
      problem(pos, `Name the rule that zotlit-check-${verb} turns off.`);
      continue;
    }
    const unknown = names.filter((name) => !rules.has(name));
    if (unknown.length > 0) {
      problem(
        pos,
        `zotlit-check knows no rule ${unknown.join(", ")}; its rules are ${[...rules].join(", ")}.`,
      );
      continue;
    }
    if (verb !== "enable" && reason === "") {
      problem(
        pos,
        `Give the reason after " -- ": zotlit-check-${verb} ${names.join(", ")} -- <reason>.`,
      );
      continue;
    }
    directives.push({
      verb,
      rules: names,
      pos,
      end,
      endLine: source.getLineAndCharacterOfPosition(end).line + 1,
    });
  }

  // Each rule of each disable directive, with the findings it turns off.
  const uses = new Map<string, number>();
  const key = (directive: Directive, rule: string) =>
    `${directive.pos}:${rule}`;
  const regions: {
    rule: string;
    from: Directive;
    to: number;
  }[] = [];
  const open = new Map<string, Directive>();
  for (const directive of directives) {
    for (const rule of directive.rules) {
      if (directive.verb === "disable-next-line") {
        uses.set(key(directive, rule), 0);
      } else if (directive.verb === "disable") {
        const before = open.get(rule);
        if (before) regions.push({ rule, from: before, to: directive.pos });
        open.set(rule, directive);
        uses.set(key(directive, rule), 0);
      } else {
        const before = open.get(rule);
        if (!before) {
          problem(
            directive.pos,
            `zotlit-check-enable ${rule} closes no zotlit-check-disable ${rule}.`,
          );
          continue;
        }
        regions.push({ rule, from: before, to: directive.pos });
        open.delete(rule);
      }
    }
  }
  for (const [rule, from] of open)
    regions.push({ rule, from, to: Number.POSITIVE_INFINITY });

  const kept = findings.filter((finding) => {
    const nextLine = directives.find(
      (directive) =>
        directive.verb === "disable-next-line" &&
        directive.endLine + 1 === finding.line &&
        directive.rules.includes(finding.rule),
    );
    const region = regions.find(
      ({ rule, from, to }) =>
        rule === finding.rule && finding.pos >= from.end && finding.pos < to,
    );
    const by = nextLine ?? region?.from;
    if (!by) return true;
    const used = key(by, finding.rule);
    uses.set(used, (uses.get(used) ?? 0) + 1);
    return false;
  });
  for (const directive of directives) {
    if (directive.verb === "enable") continue;
    for (const rule of directive.rules)
      if (uses.get(key(directive, rule)) === 0)
        problem(
          directive.pos,
          directive.verb === "disable-next-line"
            ? `zotlit-check-disable-next-line ${rule} turns off no finding on the next line; remove it.`
            : `zotlit-check-disable ${rule} turns off no finding; remove it.`,
        );
  }
  return [...kept, ...problems].toSorted((a, b) => a.pos - b.pos);
}

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { join, posix } from "node:path";

import { regex } from "@zotlit/config/regex";

import type { SkillLockEntry } from "./agent-guide-size.ts";
import { BLOCK_END, BLOCK_START, coversSkill } from "./agent-guide-size.ts";

const NAMES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "CODING_STANDARDS.md",
  "CONTRIBUTING.md",
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  "README.md",
]);

export function isAgentDoc(path: string): boolean {
  if (!path.endsWith(".md")) return false;
  if (NAMES.has(posix.basename(path))) return true;
  return (
    path.startsWith("policies/") ||
    path.includes("/policies/") ||
    path.startsWith("docs/") ||
    path.startsWith(".agents/") ||
    path.startsWith(".claude/")
  );
}

export function isAgentDocsOnly(changed: readonly string[]): boolean {
  return changed.length > 0 && changed.every((path) => isAgentDoc(path));
}

const FENCE = regex("^\\s*(?<fence>```+|~~~+)");
const HEADING = regex("^#{1,6}\\s+(?<title>.+?)(?:\\s+#+)?\\s*$");
const HTML_ANCHOR = regex('<a\\s[^>]*(?:name|id)="(?<id>[^"]+)"', "g");
const INLINE_LINK = regex(
  '\\]\\((?<target><[^>]*>|[^\\s)]+)(?:\\s+"[^"]*")?\\)',
  "g",
);
const REFERENCE_LINK = regex(
  "^\\s{0,3}\\[[^\\]]+\\]:\\s+(?<target><[^>]*>|\\S+)",
);
const CODE_SPAN = regex("(?<ticks>`+)(?<code>.+?)\\k<ticks>", "g");
const SCHEME = regex("^[a-z][a-z0-9+.-]*:", "i");
const INLINE_MARKUP = regex(
  "\\[(?<text>[^\\]]*)\\]\\([^)]*\\)|[`*~]|<[^>]+>",
  "g",
);
const SLUG_DROP = regex("[^\\p{L}\\p{M}\\p{N}\\p{Pc} -]", "gu");
const PATH_SUFFIX = regex("(?::\\d+(?:[-,]\\d+)*|#.*)$");
const TRAILING_SLASH = regex("/+$");
const WHITESPACE_CHAR = regex("\\s");
const PATH_PLACEHOLDER = regex("[*?{}<>$]");
const SKILL_DOC = regex("^((?:apps/[^/]+/)?)\\.agents/skills/([^/]+)/");
const ADR_NAME = regex("^(?<number>\\d{4})-[a-z0-9-]+\\.md$");
const MAP_LINK = regex(
  "\\]\\((?:\\./)?(?<target>[^)\\s#]+)(?:#[^)]*)?\\)",
  "g",
);
const FENCE_LINE = regex("^\\s*(?:```|~~~)");

interface DocLine {
  readonly line: number;
  readonly text: string;
}

function proseLines(text: string): DocLine[] {
  const lines: DocLine[] = [];
  let fence: string | undefined;
  let generated = false;
  for (const [index, line] of text.split("\n").entries()) {
    const trimmed = line.trim();
    if (generated) {
      generated = !BLOCK_END.test(trimmed);
      continue;
    }
    const marker = FENCE.exec(line)?.groups.fence;
    if (fence !== undefined) {
      if (
        marker !== undefined &&
        marker.startsWith(fence.charAt(0)) &&
        marker.length >= fence.length
      )
        fence = undefined;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    if (BLOCK_START.test(trimmed)) {
      generated = true;
      continue;
    }
    lines.push({ line: index + 1, text: line });
  }
  return lines;
}

export function githubSlug(heading: string): string {
  return heading
    .replaceAll(INLINE_MARKUP, (_match, text: string | undefined) => text ?? "")
    .trim()
    .toLowerCase()
    .replaceAll(SLUG_DROP, "")
    .replaceAll(" ", "-");
}

export function headingAnchors(text: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const { text: line } of proseLines(text)) {
    for (const match of line.matchAll(HTML_ANCHOR)) {
      const id = match.groups?.id;
      if (id !== undefined) anchors.add(id);
    }
    const title = HEADING.exec(line)?.groups.title;
    if (title === undefined) continue;
    const slug = githubSlug(title);
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

export interface DocReference {
  readonly line: number;
  readonly kind: "link" | "path";
  readonly target: string;
}

function isRepoPath(path: string, roots: readonly string[]): boolean {
  const slash = path.indexOf("/");
  return (
    slash > 0 &&
    roots.includes(path.slice(0, slash)) &&
    !WHITESPACE_CHAR.test(path) &&
    !PATH_PLACEHOLDER.test(path)
  );
}

export function docReferences(
  text: string,
  pathRoots: readonly string[],
): DocReference[] {
  const references: DocReference[] = [];
  for (const { line, text: content } of proseLines(text)) {
    const prose = content.replaceAll(CODE_SPAN, (match) =>
      " ".repeat(match.length),
    );
    const reference = REFERENCE_LINK.exec(prose)?.groups.target;
    const targets = [
      ...[...prose.matchAll(INLINE_LINK)].map((match) => match.groups?.target),
      reference,
    ].filter((target) => target !== undefined);
    for (const raw of targets) {
      const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
      if (target === "" || SCHEME.test(target)) continue;
      references.push({ line, kind: "link", target });
    }
    for (const match of content.matchAll(CODE_SPAN)) {
      const code = match.groups?.code?.trim() ?? "";
      if (isRepoPath(code, pathRoots))
        references.push({ line, kind: "path", target: code });
    }
  }
  return references;
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

function followLinks(tree: TrackedTree, path: string): string {
  const parts = path.split("/");
  for (let end = 1; end <= parts.length; end += 1) {
    const prefix = parts.slice(0, end).join("/");
    const target = tree.links.get(prefix);
    if (target !== undefined)
      return followLinks(tree, [target, ...parts.slice(end)].join("/"));
  }
  return path;
}

function exists(tree: TrackedTree, path: string): boolean {
  const real = followLinks(tree, path);
  return (
    real === "" ||
    real === "." ||
    tree.files.has(real) ||
    tree.directories.has(real)
  );
}

function ancestors(doc: string): string[] {
  const dirs: string[] = [];
  let dir = posix.dirname(doc);
  while (dir !== ".") {
    dirs.push(dir);
    dir = posix.dirname(dir);
  }
  return dirs;
}

export interface TrackedTree {
  readonly files: ReadonlySet<string>;
  readonly directories: ReadonlySet<string>;
  readonly links: ReadonlyMap<string, string>;
}

export function trackedTree(
  paths: readonly string[],
  links: ReadonlyMap<string, string> = new Map(),
): TrackedTree {
  const directories = new Set<string>();
  for (const path of paths) {
    let parent = posix.dirname(path);
    while (parent !== "." && !directories.has(parent)) {
      directories.add(parent);
      parent = posix.dirname(parent);
    }
  }
  return { files: new Set(paths), directories, links };
}

export interface ReferenceSource {
  readonly tree: TrackedTree;
  readonly anchors: (path: string) => ReadonlySet<string>;
  readonly pathRoots: readonly string[];
  readonly ignoreLinksOutsideRoot?: boolean;
  readonly lineDirectories?: boolean;
}

export interface BrokenReference {
  readonly reason: string;
  readonly candidates: readonly string[];
}

function repoPath(target: string): string {
  return target.replace(PATH_SUFFIX, "").replace(TRAILING_SLASH, "");
}

type BrokenReferenceSource = ReferenceSource & {
  readonly lineDirectoryList: readonly string[];
};

function brokenReference(
  doc: string,
  reference: DocReference,
  source: BrokenReferenceSource,
): BrokenReference | undefined {
  const { tree } = source;
  if (reference.kind === "path") {
    const path = repoPath(reference.target);
    const candidates = [
      path,
      ...[...ancestors(doc), ...source.lineDirectoryList].map((dir) =>
        posix.join(dir, path),
      ),
    ];
    return candidates.some((candidate) => exists(tree, candidate))
      ? undefined
      : { reason: "names no tracked file or directory", candidates };
  }
  const hash = reference.target.indexOf("#");
  const pathPart = decode(
    hash === -1 ? reference.target : reference.target.slice(0, hash),
  );
  const anchor =
    hash === -1 ? "" : decode(reference.target.slice(hash + 1)).toLowerCase();
  const path =
    pathPart === ""
      ? doc
      : posix
          .normalize(
            pathPart.startsWith("/")
              ? pathPart.slice(1)
              : posix.join(posix.dirname(doc), pathPart),
          )
          .replace(TRAILING_SLASH, "");
  if (path.startsWith("../") || path === "..")
    return source.ignoreLinksOutsideRoot
      ? undefined
      : { reason: "points outside the repository", candidates: [] };
  if (!exists(tree, path))
    return { reason: "names no tracked file or directory", candidates: [path] };
  const real = followLinks(tree, path);
  if (anchor === "" || !real.endsWith(".md") || !tree.files.has(real))
    return undefined;
  return source.anchors(real).has(anchor)
    ? undefined
    : { reason: `names no heading of ${path}`, candidates: [] };
}

export interface DocReferenceProblem {
  readonly key: string;
  readonly message: string;
  readonly candidates: readonly string[];
}

export function referenceKey(doc: string, target: string): string {
  return `${doc} -> ${target}`;
}

export function checkDocReferences(
  doc: string,
  text: string,
  source: ReferenceSource,
): DocReferenceProblem[] {
  const references = docReferences(text, source.pathRoots);
  return references.flatMap((reference) => {
    const lineDirectories = source.lineDirectories
      ? references
          .filter(
            (other) =>
              other.kind === "path" &&
              other.line === reference.line &&
              other !== reference,
          )
          .map((other) => repoPath(other.target))
          .filter((path) => source.tree.directories.has(path))
      : [];
    const broken = brokenReference(doc, reference, {
      ...source,
      lineDirectoryList: lineDirectories,
    });
    if (broken === undefined) return [];
    const what = reference.kind === "link" ? "link" : "backticked path";
    return [
      {
        key: referenceKey(doc, reference.target),
        message: `${doc}:${reference.line}: the ${what} ${reference.target} ${broken.reason}.`,
        candidates: broken.candidates,
      },
    ];
  });
}

export interface AgentDocsBaseline {
  readonly keys: ReadonlySet<string>;
  readonly file: string;
}

export function missingFromWorkTree(
  tracked: readonly string[],
  deleted: ReadonlySet<string>,
): { readonly present: string[]; readonly notices: string[] } {
  return {
    present: tracked.filter((path) => !deleted.has(path)),
    notices: [...deleted].map(
      (path) =>
        `${path} is tracked but missing from the working tree, so references to it count as broken. Run git rm ${path} to stage the removal, or git restore ${path} to bring it back.`,
    ),
  };
}

export function compareWithBaseline(
  problems: readonly DocReferenceProblem[],
  baseline: AgentDocsBaseline,
): string[] {
  const failures = problems
    .filter(({ key }) => !baseline.keys.has(key))
    .map(
      ({ message }) =>
        `${message} Point it at the tracked file or heading that holds the fact, or remove the reference.`,
    );
  const keys = new Set(problems.map(({ key }) => key));
  for (const key of baseline.keys) {
    if (!keys.has(key))
      failures.push(
        `${key} resolves now or is gone: remove it from DOC_REFERENCE_BASELINE in ${baseline.file}.`,
      );
  }
  return failures;
}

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

export interface FeatureRecipes {
  readonly folder: string;
  readonly tools: readonly [string, ...string[]];
}

const featureSections = (tool: string) => [
  "Sub-features",
  "How to get to it (user POV)",
  `Driving it with ${tool}`,
  "Gotchas",
];

export function checkFeatureRecipes(
  tracked: readonly string[],
  read: (path: string) => string,
  { folder: featureMap, tools }: FeatureRecipes,
): string[] {
  const index = `${featureMap}/README.md`;
  const recipes = tracked.filter(
    (path) =>
      posix.dirname(path) === featureMap &&
      path.endsWith(".md") &&
      path !== index,
  );
  if (recipes.length === 0) return [];
  const listed = new Set(
    [...(tracked.includes(index) ? read(index) : "").matchAll(MAP_LINK)]
      .map((match) => match.groups?.target)
      .filter((target) => target !== undefined)
      .map((target) => posix.join(featureMap, target)),
  );
  const allowed = tools.map((tool) => featureSections(tool).join("\n"));
  const expected = featureSections(tools[0])
    .map((title) => `"${title}"`)
    .join(", ");
  const otherTools = tools
    .slice(1)
    .map((tool) => `"Driving it with ${tool}"`)
    .join(" or ");
  const alternative =
    otherTools === "" ? "" : ` (${otherTools} for a recipe of that tool)`;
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
        `${path}: give the recipe the H2 sections ${expected}, in this order and no others${alternative}; it has ${sections.map((section) => `"${section}"`).join(", ") || "none"}.`,
      );
  }
  return problems;
}

export function checkAdrNames(tracked: readonly string[]): string[] {
  const failures: string[] = [];
  const numbers = new Map<string, string>();
  for (const path of tracked) {
    const dir = posix.dirname(path);
    if (dir !== "docs/adr" && !dir.endsWith("/docs/adr")) continue;
    const number = ADR_NAME.exec(posix.basename(path))?.groups.number;
    if (number === undefined) {
      failures.push(
        `${path}: name an ADR NNNN-kebab-case-title.md, with the next free four-digit number of ${dir}.`,
      );
      continue;
    }
    const first = numbers.get(`${dir}/${number}`);
    if (first === undefined) numbers.set(`${dir}/${number}`, path);
    else
      failures.push(
        `${path} has the number ${number} of ${first}: give it the next free number of ${dir}.`,
      );
  }
  return failures;
}

export interface IndexEntry {
  readonly mode: string;
  readonly path: string;
}

export function checkNoSubmodules(entries: readonly IndexEntry[]): string[] {
  return entries.flatMap(({ mode, path }) => {
    if (path === ".gitmodules")
      return [
        ".gitmodules: the repository has no submodules (ADR 0082). Vendor upstream files with the vendor-upstream script of @zotlit/scripts.",
      ];
    if (mode === "160000")
      return [
        `${path} is a submodule (ADR 0082): vendor its files with the vendor-upstream script of @zotlit/scripts instead.`,
      ];
    return [];
  });
}

export interface AgentDocsStructure {
  readonly claudeImports?: boolean;
  readonly adrNames?: boolean;
  readonly noSubmodules?: boolean;
  readonly featureRecipes?: FeatureRecipes;
}

export interface AgentDocsOptions {
  readonly docGlobs: readonly string[];
  readonly pathRoots: readonly string[];
  readonly baseline?: AgentDocsBaseline;
  readonly includeUntracked?: boolean;
  readonly ignoreLinksOutsideRoot?: boolean;
  readonly lineDirectories?: boolean;
  readonly structure?: AgentDocsStructure;
}

export interface AgentDocsResult {
  readonly failures: readonly string[];
  readonly notices: readonly string[];
  readonly docs: number;
  readonly files: readonly string[];
}

function git(root: string, args: readonly string[], input?: string): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    input,
    stdio: "pipe",
  });
}

function ignoredPaths(
  root: string,
  candidates: readonly string[],
): Set<string> {
  let output = "";
  try {
    output = git(
      root,
      ["check-ignore", "--no-index", "--stdin"],
      candidates.join("\n"),
    );
  } catch (error) {
    if (
      !(error instanceof Error && "status" in error && "stdout" in error) ||
      (error.status !== 1 && error.status !== 128)
    )
      throw error;
    output = String(error.stdout);
  }
  return new Set(output.split("\n").filter(Boolean));
}

function readRepository(
  root: string,
  options: AgentDocsOptions,
): {
  readonly index: readonly IndexEntry[];
  readonly present: readonly string[];
  readonly notices: readonly string[];
  readonly links: ReadonlyMap<string, string>;
} {
  const index = git(root, ["ls-files", "-s", "-z"])
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta = "", path = ""] = line.split("\t");
      return { mode: meta.split(" ")[0] ?? "", path };
    });
  const deleted = new Set(
    git(root, ["ls-files", "--deleted", "-z"]).split("\0").filter(Boolean),
  );
  const { present: tracked, notices } = missingFromWorkTree(
    index.map(({ path }) => path),
    deleted,
  );
  const extra = options.includeUntracked
    ? git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
        .split("\0")
        .filter((path) => path !== "" && existsSync(join(root, path)))
    : [];
  const present = [...new Set([...tracked, ...extra])];
  const links = new Map(
    index
      .filter(({ mode, path }) => mode === "120000" && !deleted.has(path))
      .map(({ path }) => [
        path,
        posix
          .normalize(
            posix.join(posix.dirname(path), readlinkSync(join(root, path))),
          )
          .replace(TRAILING_SLASH, ""),
      ]),
  );
  return { index, present, notices, links };
}

export function checkAgentDocs(
  root: string,
  options: AgentDocsOptions,
): AgentDocsResult {
  const { index, present, notices, links } = readRepository(root, options);
  const readText = (path: string) => readFileSync(join(root, path), "utf8");
  const presentSet = new Set(present);
  const lockCache = new Map<string, Readonly<Record<string, SkillLockEntry>>>();
  const ownsSkill = (skillRoot: string, name: string) => {
    if (!lockCache.has(skillRoot)) {
      const lockPath = `${skillRoot}skills-lock.json`;
      lockCache.set(
        skillRoot,
        presentSet.has(lockPath)
          ? (
              JSON.parse(readText(lockPath)) as {
                skills: Readonly<Record<string, SkillLockEntry>>;
              }
            ).skills
          : {},
      );
    }
    return coversSkill(name, lockCache.get(skillRoot) ?? {});
  };
  const anchors = new Map<string, ReadonlySet<string>>();
  const source: ReferenceSource = {
    tree: trackedTree(present, links),
    anchors: (path) => {
      const found = anchors.get(path) ?? headingAnchors(readText(path));
      anchors.set(path, found);
      return found;
    },
    pathRoots: options.pathRoots,
    ignoreLinksOutsideRoot: options.ignoreLinksOutsideRoot,
    lineDirectories: options.lineDirectories,
  };
  const docs = present.filter((path) => {
    if (links.has(path) || !path.endsWith(".md")) return false;
    if (!options.docGlobs.some((glob) => posix.matchesGlob(path, glob)))
      return false;
    const skill = SKILL_DOC.exec(path);
    if (skill === null) return true;
    return ownsSkill(skill[1] ?? "", skill[2] ?? "");
  });
  const problems = docs.flatMap((path) =>
    checkDocReferences(path, readText(path), source),
  );
  const candidates = [
    ...new Set(
      problems.flatMap(({ candidates }) =>
        candidates
          .filter((path) => followLinks(source.tree, path) === path)
          .flatMap((path) => [path, `${path}/`]),
      ),
    ),
  ];
  const ignored = ignoredPaths(root, candidates);
  const broken = problems.filter(
    ({ candidates }) =>
      !candidates.some((path) => ignored.has(path) || ignored.has(`${path}/`)),
  );
  const failures = options.baseline
    ? compareWithBaseline(broken, options.baseline)
    : broken.map(
        ({ message }) =>
          `${message} Point it at the tracked file or heading that holds the fact, or remove the reference.`,
      );
  const structure = options.structure ?? {};
  if (structure.claudeImports)
    failures.push(...checkClaudeImports(present, readText));
  if (structure.adrNames) failures.push(...checkAdrNames(present));
  if (structure.noSubmodules) failures.push(...checkNoSubmodules(index));
  if (structure.featureRecipes !== undefined)
    failures.push(
      ...checkFeatureRecipes(present, readText, structure.featureRecipes),
    );
  return { failures, notices, docs: docs.length, files: present };
}

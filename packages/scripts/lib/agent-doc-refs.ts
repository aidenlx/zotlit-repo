import { regex } from "arkregex";
import { posix } from "node:path";

import { isAgentDoc } from "./agent-docs.ts";
import { BLOCK_END, BLOCK_START } from "./agent-guide-size.ts";

export const DOC_REFERENCE_BASELINE: ReadonlySet<string> = new Set([
  ".agents/skills/docs-writing/references/fact-sheet-model.md -> docs/learn-walks",
  ".agents/skills/turborepo/SKILL.md -> docs/README.md",
  "apps/resources/AGENTS.md -> scripts/build.mjs",
  "docs/adr/0020-obsidian-guideline-review-runs-on-eslint-at-release.md -> packages/plugin-review",
  "docs/adr/0071-zotlit-query-is-one-command-over-three-datasets-with-relation-lists.md -> packages/item-query/prototype-query-cli/",
  "docs/adr/0079-the-literature-note-body-is-the-users-and-rendering-has-no-side-effects.md -> docs/research/note-refresh-user-needs.md",
  "docs/adr/0095-the-publish-repository-is-a-thin-generated-shell.md -> scripts/build.mjs",
  "docs/adr/0105-zotero-development-uses-a-separate-profile-by-default.md -> scripts/dev-server/runner.ts",
  "docs/adr/0129-zotero-keys-node-test-fixtures-and-root-workspace-edges-stay-acyclic.md -> packages/messages",
  "docs/fixture.md -> apps/obsidian/src/lib/zotero-http.ts",
  "docs/research/end-to-end-run-isolation.md -> docs/adr/0078-desktop-slots-are-a-pool-of-n-vaults.md",
  "docs/research/obsidian-graph-view-enhancement.md -> docs/research/obsidian-graph-view-reuse.md",
  "docs/research/obsidian-graph-view-enhancement.md -> packages/obsidian-api/obsidian.d.ts",
  "docs/research/obsidian-graph-view-enhancement.md -> apps/obsidian/src/services/citekey-navigation/shell.ts:77",
  "docs/research/obsidian-graph-view-enhancement.md -> apps/obsidian/src/services/citekey-navigation/hover.ts:12",
  "docs/research/obsidian-graph-view-enhancement.md -> apps/obsidian/src/services/citekey-editor/service.ts:163",
  "docs/research/obsidian-graph-view-enhancement.md -> apps/obsidian/src/services/citation-popover/popover.ts:34",
  "policies/tautological-tests.md -> packages/query-views/src/__fixtures__/query-view/query-run.ts",
]);

const REFERENCE_DOC_GLOBS = [
  "apps/*/docs/**/*.md",
  "skills/*/SKILL.md",
  "**/DESIGN.md",
  "**/models/MANIFEST.md",
  "packages/db/drizzle/ZOTERO_MIGRATION.md",
  ".github/*.md",
];

export function readsReferences(path: string): boolean {
  return (
    isAgentDoc(path) ||
    REFERENCE_DOC_GLOBS.some((glob) => posix.matchesGlob(path, glob))
  );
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
const REPO_PATH = regex(
  "^(?:apps|packages|docs|policies|\\.agents|skills|scripts)/\\S*$",
);
const PATH_PLACEHOLDER = regex("[*?{}<>$]");
const PATH_SUFFIX = regex("(?::\\d+(?:[-,]\\d+)*|#.*)$");
const TRAILING_SLASH = regex("/+$");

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

export function docReferences(text: string): DocReference[] {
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
      if (REPO_PATH.test(code) && !PATH_PLACEHOLDER.test(code))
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

export interface ReferenceSource {
  readonly tree: TrackedTree;
  readonly anchors: (path: string) => ReadonlySet<string>;
}

export interface BrokenReference {
  readonly reason: string;
  readonly candidates: readonly string[];
}

export function brokenReference(
  doc: string,
  reference: DocReference,
  source: ReferenceSource,
): BrokenReference | undefined {
  const { tree } = source;
  if (reference.kind === "path") {
    const path = reference.target
      .replace(PATH_SUFFIX, "")
      .replace(TRAILING_SLASH, "");
    const candidates = [
      path,
      ...ancestors(doc).map((dir) => posix.join(dir, path)),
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
    return { reason: "points outside the repository", candidates: [] };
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
  return docReferences(text).flatMap((reference) => {
    const broken = brokenReference(doc, reference, source);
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

import { parser } from "@lezer/markdown";
import { Effect } from "effect";
import type { TFile } from "obsidian";
import { parseLinktext } from "obsidian";

import { regex } from "@zotlit/config/regex";
import { readLiveText } from "@zotlit/obsidian-kit/effect-live-text.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";
import { parseAnnotationOpenUri } from "@zotlit/zotero-types/uri";

import { excerptAssetIdentityOf, isOwnedExcerptAssetPath } from "./contract.ts";

const markdown = parser.configure({
  defineNodes: ["WikiLink"],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        const start = next === 33 ? pos + 1 : pos;
        if (cx.char(start) !== 91 || cx.char(start + 1) !== 91) return -1;
        for (let end = start + 2; end < cx.end; end++) {
          if (cx.char(end) === 10) return -1;
          if (cx.char(end) === 92) {
            end++;
            continue;
          }
          if (cx.char(end) === 93 && cx.char(end + 1) === 93) {
            return cx.addElement(cx.elt("WikiLink", pos, end + 2));
          }
        }
        return -1;
      },
    },
  ],
});
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const WHITESPACE = /\s+/g;
const ESCAPE = regex("\\\\([!-/:-@\\[-`{-~])", "g");
const labelKey = (text: string) =>
  text.trim().replaceAll(WHITESPACE, " ").toLowerCase();

function markdownTarget(raw: string): string {
  const unwrapped = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  const unescaped = parseLinktext(unwrapped.replace(ESCAPE, "$1")).path;
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}

export interface ReferencedExcerpts {
  readonly paths: readonly string[];
  readonly linkpathByPath: ReadonlyMap<string, string>;
  readonly vaultLinksWithoutFile: readonly string[];
  readonly imagePathByAnnotationKey: ReadonlyMap<string, string>;
}

export const NO_REFERENCED_EXCERPTS: ReferencedExcerpts = {
  paths: [],
  linkpathByPath: new Map(),
  vaultLinksWithoutFile: [],
  imagePathByAnnotationKey: new Map(),
};

export function isExcerptOf(
  annotation: {
    readonly annotationKey: string;
    readonly identities: readonly string[];
  },
  previous: ReferencedExcerpts,
  path: string,
): boolean {
  return (
    isOwnedExcerptAssetPath(path, annotation.identities) ||
    previous.imagePathByAnnotationKey.get(annotation.annotationKey) === path
  );
}

export const referencedExcerpts = Effect.fnUntraced(function* (note: TFile) {
  const content = yield* readLiveText(note);
  const metadata = yield* MetadataCache;
  const paths = new Map<string, string>();
  const linkpathByPath = new Map<string, string>();
  const vaultLinksWithoutFile: string[] = [];
  for (const link of linkTargets(content)) {
    const target = yield* metadata.firstLinkpathDest(link, note.path);
    if (target) {
      paths.set(link, target.path);
      const linksByFullPath = link === target.path;
      if (linksByFullPath || !linkpathByPath.has(target.path))
        linkpathByPath.set(target.path, link);
    } else if (!URL_SCHEME.test(link)) vaultLinksWithoutFile.push(link);
  }
  const imagePathByAnnotationKey = new Map<string, string>();
  for (const [annotationKey, link] of excerptLinksByAnnotation(content)) {
    const path = paths.get(link);
    if (path) imagePathByAnnotationKey.set(annotationKey, path);
  }
  return {
    paths: [...linkpathByPath.keys()],
    linkpathByPath,
    vaultLinksWithoutFile,
    imagePathByAnnotationKey,
  } satisfies ReferencedExcerpts;
});

type MarkdownNode = ReturnType<typeof markdown.parse>["topNode"];

const LISTS_OF_BLOCKS = new Set(["Document", "BulletList", "OrderedList"]);

function excerptLinksByAnnotation(content: string): Map<string, string> {
  const links = new Map<string, string>();
  const visit = (block: MarkdownNode) => {
    const targets = linkTargets(content.slice(block.from, block.to));
    const images = new Set(
      targets.filter((target) => excerptAssetIdentityOf(target) !== null),
    );
    const annotations = new Set(
      targets.flatMap((target) => {
        const uri = parseAnnotationOpenUri(target);
        return uri ? [formatIndexedKey(uri.annotationKey, uri.groupID)] : [];
      }),
    );
    if (images.size === 0 || annotations.size === 0) return;
    const [image] = images;
    const [annotation] = annotations;
    if (
      !LISTS_OF_BLOCKS.has(block.name) &&
      images.size === 1 &&
      annotations.size === 1
    ) {
      links.set(annotation!, image!);
      return;
    }
    for (let child = block.firstChild; child; child = child.nextSibling)
      visit(child);
  };
  visit(markdown.parse(content).topNode);
  return links;
}

export function linkTargets(content: string): string[] {
  const definitions = new Map<string, string>();
  const targets: string[] = [];
  const labels: string[] = [];
  markdown.parse(content).iterate({
    enter({ node, name, from, to }) {
      if (name === "WikiLink") {
        const raw = content.slice(from, to);
        const start = raw.startsWith("!") ? 3 : 2;
        targets.push(parseLinktext(raw.slice(start, -2).split("|")[0]!).path);
      } else if (name === "LinkReference") {
        const label = node.getChild("LinkLabel"),
          url = node.getChild("URL");
        if (label && url) {
          const key = labelKey(content.slice(label.from + 1, label.to - 1));
          if (!definitions.has(key))
            definitions.set(
              key,
              markdownTarget(content.slice(url.from, url.to)),
            );
        }
      } else if (name === "Link" || name === "Image") {
        const url = node.getChild("URL");
        if (url) targets.push(markdownTarget(content.slice(url.from, url.to)));
        else {
          const label = node.getChild("LinkLabel");
          const marks = node.getChildren("LinkMark");
          const explicit = label && content.slice(label.from + 1, label.to - 1);
          if (explicit) labels.push(labelKey(explicit));
          else if (marks[0] && marks[1])
            labels.push(labelKey(content.slice(marks[0].to, marks[1].from)));
        }
      }
    },
  });
  for (const label of labels) {
    const target = definitions.get(label);
    if (target) targets.push(target);
  }
  return targets;
}

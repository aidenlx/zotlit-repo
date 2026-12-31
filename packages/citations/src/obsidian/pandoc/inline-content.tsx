import type {
  Attr,
  Blocks,
  Inline,
  Inlines,
  QuoteType,
} from "#worker/citation-engine/ast.ts";
import { Effect } from "effect";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { createElement, isValidElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { cn, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import {
  linktextTitle,
  markdownLinktext,
} from "@zotlit/plugin-kernel/worker/linktext.ts";

export interface NoteLinks {
  isUnresolved: (linkpath: string) => boolean;
  open?: (linktext: string, event: MouseEvent) => void;
}

export interface InlineContentProps {
  nodes: Inlines;
  serials?: readonly (number | undefined)[];
  links?: "render" | "suppress" | NoteLinks;
}

export function InlineContent(props: InlineContentProps) {
  return <>{renderFlow(props.nodes, contextOf(props))}</>;
}

const roots = new WeakMap<Element, Root>();

export function renderInlineContent(
  container: Element,
  props: InlineContentProps,
): void {
  const flow = renderFlow(props.nodes, contextOf(props));
  let root = roots.get(container);
  if (!root) {
    root = createRoot(container);
    roots.set(container, root);
  }
  root.render(<>{flow}</>);
  if (flow.length === 0 || container.hasChildNodes()) return;
  Effect.runSyncWith(logServices)(
    Effect.logError("Detached render left the container empty").pipe(
      Effect.annotateLogs({
        inlines: props.nodes.length,
      }),
      withLogCategory("pandoc", "renderer"),
    ),
  );
}

export function hasInlineContent(container: Element): boolean {
  return roots.has(container);
}

export function unmountInlineContent(container: Element): void {
  roots.get(container)?.unmount();
  roots.delete(container);
}

interface Context {
  serials: readonly (number | undefined)[] | undefined;
  links: "render" | "suppress" | NoteLinks;
}

function contextOf({ serials, links = "render" }: InlineContentProps): Context {
  return { serials, links };
}

export const WRAPPER_TAGS = {
  Emph: "em",
  Strong: "strong",
  Underline: "u",
  Strikeout: "del",
  Superscript: "sup",
  Subscript: "sub",
} as const;

export const QUOTE_MARKS = {
  SingleQuote: ["‘", "’"],
  DoubleQuote: ["“", "”"],
} as const satisfies Record<QuoteType["t"], readonly [string, string]>;

export const DISPLAY_CLASSES = new Set([
  "csl-block",
  "csl-indent",
  "csl-left-margin",
  "csl-right-inline",
]);

const HIGHLIGHT_CLASS = "mark";
const WIKILINK_CLASS = "wikilink";

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);

const NO_ENTRY = "⚠";

export function flowWriter<T>(append: (node: T | string) => void) {
  let spaced = true;
  let boundary = false;

  const separate = (): void => {
    if (spaced) return;
    append(" ");
    spaced = true;
  };

  const add = (node: T | string): void => {
    if (boundary) separate();
    boundary = false;
    append(node);
    spaced = false;
  };

  const endPart = (): void => {
    boundary = true;
  };

  return { separate, add, endPart };
}

function renderFlow(nodes: Inlines, context: Context): ReactNode[] {
  const flow: ReactNode[] = [];
  const { separate, add, endPart } = flowWriter<ReactNode>((node) => {
    flow.push(node);
  });
  let key = 0;

  function walk(inlines: Inlines): void {
    for (const inline of inlines) {
      switch (inline.t) {
        case "Str":
          add(inline.c);
          break;
        case "Space":
        case "SoftBreak":
          separate();
          break;
        case "LineBreak":
          add(<br key={key++} />);
          break;
        case "Emph":
        case "Strong":
        case "Underline":
        case "Strikeout":
        case "Superscript":
        case "Subscript":
          add(
            createElement(
              WRAPPER_TAGS[inline.t],
              { key: key++ },
              renderFlow(inline.c, context),
            ),
          );
          break;
        case "SmallCaps":
          add(
            <span key={key++} className="zt-citations-small-caps">
              {renderFlow(inline.c, context)}
            </span>,
          );
          break;
        case "Quoted": {
          const [open, close] = QUOTE_MARKS[inline.c[0].t];
          add(open);
          walk(inline.c[1]);
          add(close);
          break;
        }
        case "Code": {
          const [, source] = inline.c;
          add(<code key={key++}>{source}</code>);
          break;
        }
        case "Math": {
          const [, source] = inline.c;
          add(source);
          break;
        }
        case "Cite": {
          const [, content] = inline.c;
          walk(content);
          break;
        }
        case "Image": {
          const [, alt] = inline.c;
          walk(alt);
          break;
        }
        case "Span": {
          const [[, classes, keyValues], content] = inline.c;
          if (classes.includes(HIGHLIGHT_CLASS)) {
            add(
              <Highlight key={key++} color={highlightColor(keyValues)}>
                {renderFlow(content, context)}
              </Highlight>,
            );
            break;
          }
          const display = classes.some((name) => DISPLAY_CLASSES.has(name));
          if (display) separate();
          walk(content);
          if (display) endPart();
          break;
        }
        case "Link": {
          const [[, classes], children, [url, title]] = inline.c;
          if (context.links === "suppress") {
            add(plainText(children, context));
            break;
          }
          const wikilink = classes.includes(WIKILINK_CLASS);
          const linktext = wikilink ? url : markdownLinktext(url);
          if (context.links !== "render" && linktext !== null) {
            add(
              <NoteLink
                key={key++}
                linktext={linktext}
                aliased={
                  wikilink &&
                  plainText(children, context) !== linktextTitle(linktext)
                }
                links={context.links}
              >
                {renderFlow(children, context)}
              </NoteLink>,
            );
            break;
          }
          const href = linkHref(url);
          if (href === null) {
            walk(children);
            break;
          }
          add(
            <a key={key++} href={href} {...(title ? tooltipAttrs(title) : {})}>
              {renderFlow(children, context)}
            </a>,
          );
          break;
        }
        case "Note": {
          const { serials } = context;
          if (serials === undefined || serials.length === 0) {
            Effect.runSyncWith(logServices)(
              Effect.logDebug(
                "Dropped a note with no serial to stand for it",
              ).pipe(
                Effect.annotateLogs({
                  inline: inline.t,
                }),
                withLogCategory("pandoc", "renderer"),
              ),
            );
            break;
          }
          add(
            <sup key={key++} className={themeHook.entrySerial}>
              {serials.map((serial) => serial ?? NO_ENTRY).join(",")}
            </sup>,
          );
          break;
        }
        case "RawInline":
          Effect.runSyncWith(logServices)(
            Effect.logDebug("Dropped an inline the renderer cannot show").pipe(
              Effect.annotateLogs({
                inline: inline.t,
                format: inline.c[0],
              }),
              withLogCategory("pandoc", "renderer"),
            ),
          );
          break;
      }
    }
  }

  walk(nodes);
  return flow;
}

function highlightColor(keyValues: Attr[2]): string {
  return keyValues.find(([key]) => key === "data-highlight")?.[1] ?? "";
}

function Highlight({
  color,
  children,
}: {
  color: string;
  children: ReactNode;
}) {
  return (
    <mark
      className="zt-citations-highlight"
      data-highlight={color}
      style={
        color === ""
          ? undefined
          : ({
              "--zt-highlight": `var(--highlight-background-${color})`,
            } as CSSProperties)
      }
    >
      {children}
    </mark>
  );
}

export function noteLinkPress(
  linktext: string,
  open: NonNullable<NoteLinks["open"]>,
) {
  return (event: MouseEvent): void => {
    if (event.button === 2) return;
    event.preventDefault();
    open(linktext, event);
  };
}

function NoteLink({
  linktext,
  aliased,
  links: { isUnresolved, open },
  children,
}: {
  linktext: string;
  aliased: boolean;
  links: NoteLinks;
  children: ReactNode;
}) {
  const [linkpath] = linktext.split("#", 1);
  const onClick = open && noteLinkPress(linktext, open);
  return (
    <a
      className={cn(
        "internal-link",
        isUnresolved(linkpath!) && "is-unresolved",
      )}
      href={linktext}
      data-href={linktext}
      target="_blank"
      rel="noopener nofollow"
      onClick={onClick}
      onAuxClick={onClick}
      {...(aliased
        ? tooltipAttrs(linktextTitle(linktext), { placement: "top" })
        : {})}
    >
      {children}
    </a>
  );
}

export function holds(nodes: Inlines, type: "Note" | "Image"): boolean {
  return nodes.some((inline) => {
    if (inline.t === type) return true;
    switch (inline.t) {
      case "Emph":
      case "Strong":
      case "Underline":
      case "Strikeout":
      case "Superscript":
      case "Subscript":
      case "SmallCaps":
        return holds(inline.c, type);
      case "Quoted":
      case "Cite":
      case "Link":
      case "Image":
      case "Span":
        return holds(inline.c[1], type);
      case "Note":
        return inline.c.some(
          (block) =>
            (block.t === "Para" || block.t === "Plain") && holds(block.c, type),
        );
      default:
        return false;
    }
  });
}

export function noteContent(nodes: Inlines): Inlines {
  const flow: Inline[] = [];

  function addBlocks(blocks: Blocks): void {
    for (const block of blocks) {
      switch (block.t) {
        case "Plain":
        case "Para":
          if (flow.length > 0) flow.push({ t: "Space" });
          flow.push(...block.c);
          break;
        default:
          Effect.runSyncWith(logServices)(
            Effect.logDebug(
              "Dropped a note block that reads as no inline flow",
            ).pipe(
              Effect.annotateLogs({
                block: block.t,
              }),
              withLogCategory("pandoc", "renderer"),
            ),
          );
      }
    }
  }

  function walk(inlines: Inlines): void {
    for (const inline of inlines) {
      switch (inline.t) {
        case "Note":
          addBlocks(inline.c);
          break;
        case "Emph":
        case "Strong":
        case "Underline":
        case "Strikeout":
        case "Superscript":
        case "Subscript":
        case "SmallCaps":
          walk(inline.c);
          break;
        case "Quoted":
        case "Cite":
        case "Link":
        case "Image":
        case "Span":
          walk(inline.c[1]);
          break;
        default:
          break;
      }
    }
  }

  walk(nodes);
  return flow;
}

export function inlineText(nodes: Inlines): string {
  return plainText(nodes, contextOf({ nodes }));
}

function plainText(inlines: Inlines, context: Context): string {
  return textOf(renderFlow(inlines, context));
}

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) {
    return textOf((node.props as { children?: ReactNode }).children);
  }
  return "";
}

export function linkHref(url: string): string | null {
  const target = URL.parse(url);
  return target && LINK_SCHEMES.has(target.protocol) ? url : null;
}

import type { Inlines } from "#worker/citation-engine/ast.ts";
import { escapeAttribute, escapeText } from "entities/escape";

import {
  DISPLAY_CLASSES,
  flowWriter,
  inlineText,
  linkHref,
  QUOTE_MARKS,
  WRAPPER_TAGS,
} from "#obsidian/pandoc/inline-content.tsx";

export interface CopiedBibliographyEntry {
  readonly marker: Inlines | undefined;
  readonly content: Inlines;
}

export interface CopiedBibliography {
  html: string;
  text: string;
}

export function toCopiedBibliography(
  entries: readonly CopiedBibliographyEntry[],
): CopiedBibliography {
  return {
    html: entries.map(richEntry).join("\n"),
    text: copiedBibliographyText(entries),
  };
}

function richEntry({ marker, content }: CopiedBibliographyEntry): string {
  const label = marker === undefined ? "" : collapse(inlineText(marker));
  const lead = label ? escapeText(`${label} `) : "";
  return `<p>${lead}${portable(content)}</p>`;
}

function portable(nodes: Inlines): string {
  let html = "";
  const { separate, add, endPart } = flowWriter<string>((part) => {
    html += part;
  });

  function walk(inlines: Inlines): void {
    for (const inline of inlines) {
      switch (inline.t) {
        case "Str":
          add(escapeText(inline.c));
          break;
        case "Space":
        case "SoftBreak":
          separate();
          break;
        case "Emph":
        case "Strong":
        case "Underline":
        case "Strikeout":
        case "Superscript":
        case "Subscript": {
          const tag = WRAPPER_TAGS[inline.t];
          add(`<${tag}>${portable(inline.c)}</${tag}>`);
          break;
        }
        case "SmallCaps":
          add(
            `<span style="font-variant: small-caps;">${portable(inline.c)}</span>`,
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
          add(escapeText(source));
          break;
        }
        case "Math": {
          const [, source] = inline.c;
          add(escapeText(source));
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
          const [[, classes], content] = inline.c;
          const display = classes.some((name) => DISPLAY_CLASSES.has(name));
          if (display) separate();
          walk(content);
          if (display) endPart();
          break;
        }
        case "Link": {
          const [, children, [url]] = inline.c;
          const href = linkHref(url);
          if (href === null) {
            walk(children);
            break;
          }
          add(`<a href="${escapeAttribute(href)}">${portable(children)}</a>`);
          break;
        }
        case "LineBreak":
        case "Note":
        case "RawInline":
          break;
      }
    }
  }

  walk(nodes);
  return html;
}

export function copiedBibliographyText(
  entries: readonly CopiedBibliographyEntry[],
): string {
  return entries.map(plainEntry).join("\n\n");
}

function plainEntry({ marker, content }: CopiedBibliographyEntry): string {
  const body = collapse(inlineText(content));
  const label = marker === undefined ? "" : collapse(inlineText(marker));
  return [label, body].filter(Boolean).join(" ");
}

function collapse(text: string): string {
  return text.replaceAll(/[\t\n\r ]+/g, " ").trim();
}

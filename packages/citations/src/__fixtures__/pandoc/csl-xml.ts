import { vi } from "vitest";

import { regex } from "@zotlit/config/regex";

import * as cslXml from "#core/pandoc/csl-xml.ts";
import type { XmlElement } from "#core/pandoc/csl-xml.ts";

interface ElementFixture extends XmlElement {
  readonly children: XmlElement[];
}

const TAG = regex("<(/?)(?:[\\w-]+:)?([\\w-]+)[^>]*?(/?)>", "g");

export const xmlElement = (
  localName: string,
  ...children: XmlElement[]
): ElementFixture => ({ localName, children });

export function elementsOf(xml: string): XmlElement | null {
  const file = xmlElement("");
  const open = [file];
  for (const [, close, name = "", empty] of xml.matchAll(TAG)) {
    if (close) {
      if (open.pop()?.localName !== name) return null;
      continue;
    }
    const element = xmlElement(name);
    open.at(-1)?.children.push(element);
    if (!empty) open.push(element);
  }
  return open.length === 1 ? (file.children[0] ?? null) : null;
}

export function stubParseXml(): void {
  vi.spyOn(cslXml, "parseXml").mockImplementation(elementsOf);
}

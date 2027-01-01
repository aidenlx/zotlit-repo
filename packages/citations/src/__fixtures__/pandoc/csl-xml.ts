import { vi } from "vitest";

import * as cslXml from "#core/pandoc/csl-xml.ts";
import type { XmlElement } from "#core/pandoc/csl-xml.ts";

export const xmlElement = (
  localName: string,
  ...children: XmlElement[]
): XmlElement => ({ localName, children });

export const STANDALONE = xmlElement(
  "style",
  xmlElement("citation", xmlElement("layout")),
);

export function stubParseXmlAsStandalone(): {
  parseAs: (xml: string, root: XmlElement | null) => string;
} {
  const named = new Map<string, XmlElement | null>();
  vi.spyOn(cslXml, "parseXml").mockImplementation((xml) => {
    const root = named.get(xml);
    return root === undefined ? STANDALONE : root;
  });
  return {
    parseAs: (xml, root) => {
      named.set(xml, root);
      return xml;
    },
  };
}

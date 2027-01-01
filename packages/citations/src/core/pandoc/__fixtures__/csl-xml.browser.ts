import { parseXml } from "#core/pandoc/csl-xml.ts";
import type { XmlElement } from "#core/pandoc/csl-xml.ts";

const CSL = 'xmlns:csl="http://purl.org/net/xbiblio/csl" version="1.0"';

const copy = ({ localName, children }: XmlElement): XmlElement => ({
  localName,
  children: [...children].map(copy),
});

function parsed(xml: string): XmlElement | null {
  const root = parseXml(xml);
  return root && copy(root);
}

export function run() {
  return {
    standalone: parsed(
      `<csl:style ${CSL}><csl:info/><csl:bibliography><csl:layout/></csl:bibliography></csl:style>`,
    ),
    dependent: parsed(`<csl:style ${CSL}><csl:info/></csl:style>`),
    cutShort: parsed(`<csl:style ${CSL}><csl:citation><csl:layout/>`),
  };
}

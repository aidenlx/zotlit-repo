import { parseXml } from "#core/pandoc/csl-xml.ts";
import type { XmlElement } from "#core/pandoc/csl-xml.ts";

const CSL = 'xmlns="http://purl.org/net/xbiblio/csl" version="1.0"';

export const CSL_FILES = {
  citationAndBibliography: `<?xml version="1.0" encoding="utf-8"?>
<style ${CSL} class="in-text">
  <info><title>Journal</title><id>journal</id><updated>2020-01-01T00:00:00+00:00</updated></info>
  <citation><layout prefix="(" suffix=")"><text variable="title"/></layout></citation>
  <bibliography><layout><date variable="issued" prefix=" "><date-part name="month" form="long"/></date></layout></bibliography>
</style>`,
  bibliographyOnly: `<style ${CSL}><info><id>apa</id></info><bibliography><layout /></bibliography></style>`,
  dependent: `<style xmlns='http://purl.org/net/xbiblio/csl' default-locale = 'de-DE'><info><link href = 'nature' rel = 'independent-parent'/></info></style>`,
  prefixed: `<cs:style xmlns:cs="http://purl.org/net/xbiblio/csl"><cs:info><cs:id>nature</cs:id></cs:info></cs:style>`,
  otherRoot: `<info><id>nature</id><link href="nature" rel="independent-parent"/></info>`,
  layoutNotClosed: `<style ${CSL}><bibliography><layout><text value="x"/></bibliography></style>`,
  cutShort: `<style ${CSL}><info><id>nature</id></info>`,
};

const copy = ({ localName, children }: XmlElement): XmlElement => ({
  localName,
  children: [...children].map(copy),
});

function parsed(xml: string): XmlElement | null {
  const root = parseXml(xml);
  return root && copy(root);
}

export const run = () =>
  Object.entries(CSL_FILES).map(([name, xml]) => [name, parsed(xml)]);

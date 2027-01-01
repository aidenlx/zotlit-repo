const PARSER_ERROR = "parsererror";

export interface XmlElement {
  readonly localName: string;
  readonly children: Iterable<XmlElement>;
}

export function parseXml(xml: string): XmlElement | null {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  return parsed.getElementsByTagName(PARSER_ERROR).length > 0
    ? null
    : parsed.documentElement;
}

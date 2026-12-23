import type { FontFacts } from "@zotlit/db/pdf-record";

/** Some files have the prefix of two producers. */
const SUBSET_PREFIX = /^(?:[A-Z]{6}\+)+/;

/** What a producer adds after the name: an object number, the encoding, or the character block of an Arbortext "Adv" font. */
const PRODUCER_SUFFIX =
  /(?:\*\d+|-Identity-[HV]|(?:-|--)(?:GBK|GB|KSC|B5|SJIS)\w*-[\w-]+|(?<=^\w*Adv.*)\+[\da-f]{2})$/;

/** The names of the TeX fonts tell the style: CMBX is bold and CMTI is italic. */
const TEX_BOLD = /^(?:(?:CM|SF|EC)(?:BX|BI|SX)|CMB\d|CMSSBX|CMMIB|CMBSY)/i;
const TEX_ITALIC = /^(?:(?:CM|SF|EC)(?:TI|SL|BI|BXTI|BXSL)|CMMI|CMSSI)/i;

const BOLD =
  /bold|black(?!board)|heavy|demi(?!light)|-medi(?:ital)?$|[-.,]BI?$|-(?:Sm)?Bd/i;
const ITALIC = /ital|obliq|slant|[-.,]B?I$/i;
/** With its capital, because "it" is in many names. */
const SHORT_ITALIC = /Ita?$/;

const STYLE_SUFFIXES = [
  // A weight before a width: "MyriadPro-BoldSemiCn" goes with "MyriadPro-SemiCn".
  /(?:Extra|Ultra|Semi|Demi)?(?:[Bb]old|Black|Light|Medium|Regular)(?=(?:Semi|Extra|Ultra)?(?:Cn|Cond|Condensed|Narrow)(?:It|Ital|Italic)?$)/,
  /(?<=Cn|Cond|Condensed|Narrow)(?:It|Ital)$/,
  /(?: ?(?:PSMT|PS|MT)|[-.,](?:B|I|BI))$/,
  // A word such as "Roman" is a style only after a separator: "Times-Roman", but "TimesNewRoman".
  /[-.,](?:Regular|Regu|Roman|Roma|Normal|Book|Medium|Medi|Black|Heavy|Thin|Light|Extra|Ultra|Semi|Demi|SmBd|Bold|Bd|Italic|Ital|Ita|It|Oblique|MT)+\d*$/i,
  / ?(?:Extra|Ultra|Semi|Demi)?(?:Bold|Italic|Oblique|Light)$/i,
];

function familyOf(name: string): string {
  const shorter = STYLE_SUFFIXES.reduce(
    (family, suffix) => family.replace(suffix, "") || family,
    name,
  );
  return shorter === name ? name : familyOf(shorter);
}

export function fontFacts(
  name: string,
  host: { readonly bold?: boolean; readonly italic?: boolean } = {},
): FontFacts {
  const plain = name.replace(SUBSET_PREFIX, "").replace(PRODUCER_SUFFIX, "");
  return {
    name,
    family: familyOf(plain),
    bold: host.bold === true || BOLD.test(plain) || TEX_BOLD.test(plain),
    italic:
      host.italic === true ||
      ITALIC.test(plain) ||
      SHORT_ITALIC.test(plain) ||
      TEX_ITALIC.test(plain),
  };
}

import { regex } from "@zotlit/config/regex";

// The training code had the tables of Unicode 15.0, so a character that came later counts as an unknown one.
export const NEWER_UNICODE =
  // oxlint-disable-next-line no-misleading-character-class -- The combining characters are members of their own.
  /[\u{88f}\u{897}\u{c5c}\u{cdc}\u{1acf}-\u{1add}\u{1ae0}-\u{1aeb}\u{1b4e}-\u{1b4f}\u{1b7f}\u{1c89}-\u{1c8a}\u{20c1}\u{2427}-\u{2429}\u{2b96}\u{2ffc}-\u{2fff}\u{31e4}-\u{31e5}\u{31ef}\u{a7cb}-\u{a7cf}\u{a7d2}\u{a7d4}\u{a7da}-\u{a7dc}\u{a7f1}\u{fbc3}-\u{fbd2}\u{fd90}-\u{fd91}\u{fdc8}-\u{fdce}\u{105c0}-\u{105f3}\u{10940}-\u{10959}\u{10d40}-\u{10d65}\u{10d69}-\u{10d85}\u{10d8e}-\u{10d8f}\u{10ec2}-\u{10ec7}\u{10ed0}-\u{10ed8}\u{10efa}-\u{10efc}\u{11380}-\u{11389}\u{1138b}\u{1138e}\u{11390}-\u{113b5}\u{113b7}-\u{113c0}\u{113c2}\u{113c5}\u{113c7}-\u{113ca}\u{113cc}-\u{113d5}\u{113d7}-\u{113d8}\u{113e1}-\u{113e2}\u{116d0}-\u{116e3}\u{11b60}-\u{11b67}\u{11bc0}-\u{11be1}\u{11bf0}-\u{11bf9}\u{11db0}-\u{11ddb}\u{11de0}-\u{11de9}\u{11f5a}\u{13460}-\u{143fa}\u{16100}-\u{16139}\u{16d40}-\u{16d79}\u{16ea0}-\u{16eb8}\u{16ebb}-\u{16ed3}\u{16ff2}-\u{16ff6}\u{187f8}-\u{187ff}\u{18cff}\u{18d09}-\u{18d1e}\u{18d80}-\u{18df2}\u{1cc00}-\u{1ccfc}\u{1cd00}-\u{1ceb3}\u{1ceba}-\u{1ced0}\u{1cee0}-\u{1cef0}\u{1e5d0}-\u{1e5fa}\u{1e5ff}\u{1e6c0}-\u{1e6de}\u{1e6e0}-\u{1e6f5}\u{1e6fe}-\u{1e6ff}\u{1f6d8}\u{1f777}-\u{1f77a}\u{1f8b2}-\u{1f8bb}\u{1f8c0}-\u{1f8c1}\u{1f8d0}-\u{1f8d8}\u{1fa54}-\u{1fa57}\u{1fa89}-\u{1fa8a}\u{1fa8e}-\u{1fa8f}\u{1fabe}\u{1fac6}\u{1fac8}\u{1facd}\u{1fadc}\u{1fadf}\u{1fae9}-\u{1faea}\u{1faef}\u{1fbcb}-\u{1fbef}\u{1fbfa}\u{2b73a}-\u{2b73f}\u{2cea2}-\u{2cead}\u{2ebf0}-\u{2ee5d}\u{323b0}-\u{33479}]/gu;
// The digits of Python's `str.isdigit`, which made the training data.
export const DIGIT =
  /[\p{Nd}\u{b2}-\u{b3}\u{b9}\u{1369}-\u{1371}\u{19da}\u{2070}\u{2074}-\u{2079}\u{2080}-\u{2089}\u{2460}-\u{2468}\u{2474}-\u{247c}\u{2488}-\u{2490}\u{24ea}\u{24f5}-\u{24fd}\u{24ff}\u{2776}-\u{277e}\u{2780}-\u{2788}\u{278a}-\u{2792}\u{10a40}-\u{10a43}\u{10e60}-\u{10e68}\u{11052}-\u{1105a}\u{1f100}-\u{1f10a}]/gu;
export const PAGE_NUMBER =
  /^[\s\p{Nd}ivxlcIVXLC.\-–—•·|/]+$|^(?:page|p\.?|第)?\s*\p{Nd}+\s*(?:of|\/|页|頁)\s*\p{Nd}*\s*\p{Nd}*$/iu;
export const CAPTION =
  /^\s*(?:(?:supplementary|supplemental|extended data|appendix)\s+)?(?:fig(?:ure|\.)?|table|tab\.|scheme|box|plate|chart|图|圖|表|그림|표|図|figura|tabla|tabela|quadro|abb\.|tableau)\s*\.?\s*[A-Z]?\p{Nd}/iu;
export const LEGAL =
  /©|\(c\)\s*(?:19|20)|copyright|creative commons|open.access|all rights reserved|licen[cs]e|(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))issn(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))|doi\.org|www\.|https?:\/\/|(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))doi\s*:|published by|downloaded from|(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))vol(?:ume)?\.?\s*\p{Nd}|开放获取|版权|第\s*\p{Nd}+\s*[卷期]|(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))(?:19|20)\p{Nd}\p{Nd}\s*年|(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))j(?:ournal)? .{0,40}\((?:19|20)\p{Nd}\p{Nd}\)/iu;
export const NUMBERED =
  /^\s*(?:\p{Nd}{1,2}(?:\.\p{Nd}{1,2}){0,3}\.?|[IVX]{1,5}\.|[A-Z]\.|第.{1,3}[章节]|[一二三四五六七八九十]{1,3}[、.])\s*\S/u;
export const SECTION_NAME =
  /^\s*(?:(?:\p{Nd}{1,2}(?:\.\p{Nd}{1,2}){0,3}|[IVX]{1,5}|[A-Z])[.\s)\u3000]+)?(?:abstract|summary|resumen|resumo|r[eé]sum[eé]|introduction|background|overview|related\s+work|literature\s+review|methods?|materials?\s+and\s+methods?|methodology|experimental|patients?\s+and\s+methods?|study\s+design|results?|findings|results?\s+and\s+discussion|discussion|limitations?|conclusions?|future\s+work|acknowledg(?:e)?ments?|references?|bibliography|works?\s+cited|notes?|appendix|appendices|funding|ethics|conflicts?\s+of\s+interest|competing\s+interests?|author\s+contributions?|data\s+availability|supplementary|摘要|引言|前言|绪论|材料与方法|资料与方法|研究方法|方法|实验|结果|结果与分析|讨论|结论|结语|致谢|参考文献|引用文献|附录|초록|요약|서론|배경|연구\s*방법|방법|연구\s*결과|결과|고찰|논의|결론|참고문헌|감사의\s*글|부록|要旨|はじめに|序論|背景|方法|結果|考察|結論|おわりに|謝辞|参考文献)\s*[:：.]?\s*$/iu;
export const NUMBER_FAMILIES = [
  regex(
    "^\\s*(\\p{Nd}{1,2})\\s*\\.\\s*(\\p{Nd}{1,2})\\s*\\.\\s*(\\p{Nd}{1,2})",
    "u",
  ),
  regex("^\\s*(\\p{Nd}{1,2})\\s*\\.\\s*(\\p{Nd}{1,2})(?:[.\\s\\u3000]|$)", "u"),
  regex("^\\s*(\\p{Nd}{1,2})\\s*[.、]\\s*\\S", "u"),
  regex("^\\s*([IVX]{1,5})\\s*[.\\s]\\s*\\S", "u"),
  /^\s*(?:chapter|part|section|appendix|第.{1,3}[章节])(?:(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])|(?<=[\p{L}\p{N}_])(?![\p{L}\p{N}_]))/iu,
  /^\s*[一二三四五六七八九十]{1,3}[、.．\s]/u,
  /^\s*(?:\(\p{Nd}{1,2}\)|\p{Nd}{1,2}\))/u,
];

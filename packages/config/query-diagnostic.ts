export function instruction(text: string) {
  return (
    /[\s=]/u.test(text) &&
    /(?:^|[.:;,—]\s+|\b(?:then|so|or|and)\s+)(?:please\s+)?(?:add|ask|bind|call|change|check|choose|close|convert|correct|define|drop|enter|exclude|give|include|join|keep|leave|list the|make|name (?:its|each|one)|narrow|omit|open|pass|prefix|provide|put|quote|read it|reduce|remove|replace|request fewer|retry|run|select|set|specify|supply|switch|try|type the|use|wait|write)(?=\s|:)|\b(?:such as|for example|as in|e\.g\.|(?:filter|search|group|library|fields|sort|formulas|limit|output|from|kind)=)/iu.test(
      text,
    )
  );
}

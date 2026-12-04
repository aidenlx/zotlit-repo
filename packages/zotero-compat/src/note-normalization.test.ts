import { expect, it } from "vitest";

import { cleanNoteText, noteToTitle } from "./note.ts";

function referenceCleanNoteText(text: string): string {
  return Array.from(text)
    .filter((char) => {
      const code = char.codePointAt(0)!;
      return !(
        code <= 0x08 ||
        code === 0x0b ||
        code === 0x0c ||
        (code >= 0x0e && code <= 0x1f) ||
        code === 0x7f
      );
    })
    .join("")
    .trim();
}

it("matches the code-point filter for controls, whitespace and surrogate boundaries", () => {
  const alphabet = [
    ...Array.from({ length: 33 }, (_, code) => String.fromCharCode(code)),
    "\u007f",
    "\u0080",
    "\u00a0",
    "\ufeff",
    "a",
    "📚",
    "\ud800",
    "\udfff",
  ];
  for (const left of alphabet) {
    for (const middle of alphabet) {
      for (const right of alphabet) {
        const input = left + middle + right;
        const expected = referenceCleanNoteText(input);
        expect(cleanNoteText(input)).toBe(expected);
      }
    }
  }
});

it("collapses spaces across elements and entities before counting UTF-16 code units", () => {
  const start = "x".repeat(118);
  expect(noteToTitle(`<p>${start} <b> </b>&#32;📚</p>`)).toBe(
    `${start} \ud83d`,
  );
});

it("keeps trailing title whitespace only when it survives the opening-line trim", () => {
  const start = "x".repeat(119);
  for (const separator of ["&#10;", ""]) {
    const html = `<blockquote>\n${start}&#32;${separator}</blockquote>`;
    expect(noteToTitle(html)).toBe(start);
    expect(noteToTitle(`${html}<p>more</p>`)).toBe(`${start} `);
  }
  expect(noteToTitle("<br>\n  title")).toBe("title");
  expect(noteToTitle("<p>one &#10;</p>")).toBe("one ");
});

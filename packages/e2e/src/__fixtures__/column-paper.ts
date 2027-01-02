import { buildPdf } from "@zotlit/pdf-reader/test/pdf";

export function columnPaper(): Uint8Array {
  const column = (x: number, sentence: string) =>
    `BT /F1 12 Tf ${x} 720 Td 15 TL ${Array.from({ length: 42 }, (_, i) =>
      `(${i === 10 ? sentence : "The sample included coastal forests."}) Tj T*`,
    ).join("\n")} ET`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    ...["We measured rainfall in the canopy.", "Pine trees were the most common."].flatMap((sentence, i) => {
      const content = `${column(72, "We surveyed a total of twelve sites.")}\n${column(324, sentence)}`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ]);
}

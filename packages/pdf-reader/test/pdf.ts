import type { WholeDocumentSource } from "#/core/index.ts";

export function buildPdf(objects: readonly string[]): Uint8Array {
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

export function columnPaper(): Uint8Array {
  const column = (x: number, sentence: string) =>
    `BT /F1 12 Tf ${x} 720 Td 15 TL ${Array.from(
      { length: 42 },
      (_, i) =>
        `(${i === 10 ? sentence : "The sample included coastal forests."}) Tj T*`,
    ).join("\n")} ET`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>",
    ...[
      `${column(72, "We surveyed a total of twelve sites.")}\n${column(324, "We measured rainfall in the canopy.")}`,
      `72 90 468 640 re S\n${column(80, "Pine trees were the most common.")}`,
      `${column(72, "The effect was very negative.")}\n${column(324, "We surveyed a total of twelve sites.")}`,
    ].flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ]);
}

export function pdfDataUrl(pdf: Uint8Array): string {
  let binary = "";
  for (const byte of pdf) binary += String.fromCodePoint(byte);
  return `data:application/pdf;base64,${btoa(binary)}`;
}

export function pagesPdf(
  pages: number,
  annotations: Readonly<Record<number, string>> = {},
): Uint8Array {
  const first = 3;
  const kids = Array.from(
    { length: pages },
    (_, index) => `${first + index * 2} 0 R`,
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`,
  ];
  for (let index = 0; index < pages; index++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${index + 1}) Tj ET`;
    const annots = annotations[index] ? ` /Annots [${annotations[index]}]` : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${first + index * 2 + 1} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>${annots} >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  return buildPdf(objects);
}

export function sizedPdf(
  sizes: readonly (readonly [width: number, height: number])[],
): Uint8Array {
  const kids = sizes.map((_, index) => `${3 + index} 0 R`);
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${sizes.length} >>`,
    ...sizes.map(
      ([width, height]) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << >> >>`,
    ),
  ]);
}

export interface PdfLine {
  readonly text: string;
  readonly size: number;
}

export function linesPdf(pages: readonly (readonly PdfLine[])[]): Uint8Array {
  const kids = pages.map((_, index) => `${3 + index * 2} 0 R`);
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`,
    ...pages.flatMap((lines, index) => {
      const content = lines
        .map(
          ({ text, size }, line) =>
            `BT /F1 ${size} Tf 72 ${600 - 14 * line} Td (${text}) Tj ET`,
        )
        .join("\n");
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ]);
}

export function bookPdf(pages: number, padding: number): Uint8Array {
  const leaves = 20;
  const nodes = Math.ceil(pages / leaves);
  const firstNode = 3;
  const firstPage = firstNode + nodes;
  const firstContent = firstPage + pages;
  const ref = (object: number) => `${object} 0 R`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: nodes }, (_, node) => ref(firstNode + node)).join(" ")}] /Count ${pages} >>`,
  ];
  for (let node = 0; node < nodes; node++) {
    const start = node * leaves;
    const count = Math.min(leaves, pages - start);
    const kids = Array.from({ length: count }, (_, index) =>
      ref(firstPage + start + index),
    );
    objects.push(
      `<< /Type /Pages /Parent 2 0 R /Kids [${kids.join(" ")}] /Count ${count} >>`,
    );
  }
  for (let index = 0; index < pages; index++) {
    objects.push(
      `<< /Type /Page /Parent ${ref(firstNode + Math.floor(index / leaves))} /MediaBox [0 0 612 792] /Contents ${ref(firstContent + index)} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
    );
  }
  for (let index = 0; index < pages; index++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${index + 1}) Tj ET`;
    objects.push(
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  objects.push(
    `<< /Length ${padding} >>\nstream\n${"0".repeat(padding)}\nendstream`,
  );
  return buildPdf(objects);
}

export function paddingBeforeContentPdf(
  pages: number,
  padding: number,
): Uint8Array {
  const firstPage = 3;
  const firstContent = firstPage + pages;
  const ref = (object: number) => `${object} 0 R`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, index) => ref(firstPage + index)).join(" ")}] /Count ${pages} >>`,
  ];
  for (let index = 0; index < pages; index++) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${ref(firstContent + index * 2 + 1)} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
    );
  }
  for (let index = 0; index < pages; index++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${index + 1}) Tj ET`;
    objects.push(
      `<< /Length ${padding} >>\nstream\n${"0".repeat(padding)}\nendstream`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  return buildPdf(objects);
}

export function nestedPagesPdf(
  nodes: readonly number[],
  padding: number,
): Uint8Array {
  const pages = nodes.reduce((sum, count) => sum + count, 0);
  const firstNode = 3;
  const firstPad = firstNode + nodes.length;
  const ref = (object: number) => `${object} 0 R`;
  const pageRef = (index: number) => ref(firstPad + index * 3 + 1);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${nodes.map((_, node) => ref(firstNode + node)).join(" ")}] /Count ${pages} >>`,
  ];
  const parents: number[] = [];
  let start = 0;
  nodes.forEach((count, node) => {
    const kids = Array.from({ length: count }, (_, index) =>
      pageRef(start + index),
    );
    objects.push(
      `<< /Type /Pages /Parent 2 0 R /Kids [${kids.join(" ")}] /Count ${count} >>`,
    );
    parents.push(...kids.map(() => firstNode + node));
    start += count;
  });
  for (let index = 0; index < pages; index++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${index + 1}) Tj ET`;
    objects.push(
      `<< /Length ${padding} >>\nstream\n${"0".repeat(padding)}\nendstream`,
      `<< /Type /Page /Parent ${ref(parents[index]!)} /MediaBox [0 0 612 792] /Contents ${ref(firstPad + index * 3 + 2)} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  return buildPdf(objects);
}

export function bytesSource(
  name: string,
  bytes: Uint8Array,
  onRead?: () => void,
): WholeDocumentSource {
  return {
    key: name,
    name,
    read: async () => {
      onRead?.();
      return bytes.slice();
    },
  };
}

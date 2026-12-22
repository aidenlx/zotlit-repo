import { buildPdf } from "./pdf.ts";
const PAGES = 200;
const LEAVES = 10;
const NODES = PAGES / LEAVES;
const SIDE = 256;
const IMAGE = SIDE * SIDE;
export type Layout = "front" | "spread";

export function layoutPdf(layout: Layout): Uint8Array {
  const pixels = new Uint8Array(IMAGE);
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>"];
  type Entry = { kind: "node" | "page" | "content" | "image"; page: number };
  const order: Entry[] = [];
  const tree: Entry[] = Array.from({ length: NODES }, (_, node) => ({
    kind: "node",
    page: node,
  }));
  if (layout === "front") {
    order.push(...tree);
    for (let page = 0; page < PAGES; page++) {
      order.push(
        { kind: "page", page },
        { kind: "content", page },
        { kind: "image", page },
      );
    }
  } else {
    for (let page = 0; page < PAGES; page++)
      order.push({ kind: "content", page });
    const images = Array.from(
      { length: PAGES },
      (_, page) => (page + PAGES / 2) % PAGES,
    );
    for (const page of images) order.push({ kind: "image", page });
    for (let page = 0; page < PAGES; page++) order.push({ kind: "page", page });
    order.push(...tree);
  }
  const number = new Map<string, number>();
  order.forEach((entry, index) => {
    number.set(`${entry.kind}:${entry.page}`, index + 3);
  });
  const ref = (key: string) => `${number.get(key)!} 0 R`;
  const nodes = Array.from({ length: NODES }, (_, node) => ref(`node:${node}`));
  objects.push(`<< /Type /Pages /Kids [${nodes.join(" ")}] /Count ${PAGES} >>`);
  for (const { kind, page } of order) {
    if (kind === "node") {
      const kids = Array.from({ length: LEAVES }, (_, leaf) =>
        ref(`page:${page * LEAVES + leaf}`),
      );
      objects.push(
        `<< /Type /Pages /Parent 2 0 R /Kids [${kids.join(" ")}] /Count ${LEAVES} >>`,
      );
    } else if (kind === "page") {
      objects.push(
        `<< /Type /Page /Parent ${ref(`node:${Math.floor(page / LEAVES)}`)} /MediaBox [0 0 612 792] /Contents ${ref(`content:${page}`)} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im1 ${ref(`image:${page}`)} >> >> >>`,
      );
    } else if (kind === "content") {
      const content = `q 400 0 0 400 106 300 cm /Im1 Do Q BT /F1 24 Tf 72 720 Td (Page ${page + 1}) Tj ET`;
      objects.push(
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      );
    } else {
      for (let index = 0; index < IMAGE; index++) {
        pixels[index] = (index * 7 + page * 13 + (index >> 8)) & 0x7f;
      }
      let data = "";
      for (let row = 0; row < SIDE; row++) {
        data += String.fromCharCode(
          ...pixels.subarray(row * SIDE, (row + 1) * SIDE),
        );
      }
      objects.push(
        `<< /Type /XObject /Subtype /Image /Width ${SIDE} /Height ${SIDE} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${IMAGE} >>\nstream\n${data}\nendstream`,
      );
    }
  }
  return buildPdf(objects);
}

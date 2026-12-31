import type {
  ContentNode,
  ThumbnailMark,
} from "#/core/extensions/contribution.ts";
import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import { oneOfEach } from "#test/contributions.ts";
import {
  fixtureSource,
  frame,
  mountFixture,
  until,
  within,
} from "#test/reader.ts";

const PDF = "pdf-reader/navigation.pdf";

export const OUTLINE = [
  { title: "Introduction", pageIndex: 0, top: null, items: [] },
  {
    title: "Methods",
    pageIndex: 2,
    top: null,
    items: [
      { title: "Sampling", pageIndex: 3, top: null, items: [] },
      { title: "Analyse", pageIndex: 4, top: null, items: [] },
    ],
  },
  { title: "Résultats", pageIndex: 5, top: null, items: [] },
];

export const partsIn = (root: ParentNode, name: string) => [
  ...root.querySelectorAll<HTMLElement>(`[data-zpr-part="${name}"]`),
];

export async function shownPart(
  root: ParentNode,
  name: string,
): Promise<HTMLElement> {
  await until(`the part ${name}`, () => partsIn(root, name).length > 0);
  return partsIn(root, name)[0]!;
}

export const textOf = (root: ParentNode, name: string) =>
  partsIn(root, name)[0]?.textContent ?? null;

export async function frames(count: number): Promise<void> {
  for (let at = 0; at < count; at++) await frame();
}

export function focusIn(): string | null {
  const { activeElement } = document;
  const part = activeElement?.closest<HTMLElement>("[data-zpr-part]");
  return part?.dataset.zprPart ?? null;
}

export const titles = ({ root }: PdfReader) =>
  partsIn(root, "outline-item").map(
    (row) => row.querySelector(".tree-item-inner")!.textContent,
  );

export const markedRow = ({ root }: PdfReader) =>
  partsIn(root, "outline-item").find(({ dataset }) => dataset.active === "")
    ?.textContent ?? null;

export const row = ({ root }: PdfReader, title: string) =>
  partsIn(root, "outline-item").find((element) =>
    element.textContent.includes(title),
  )!;

export const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

export function point(
  target: HTMLElement,
  type: string,
  at: Partial<PointerEventInit>,
) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      ...at,
    }),
  );
}

export function searchFor(
  { root }: PdfReader,
  words: string,
): HTMLInputElement {
  const [field] = partsIn(root, "contents-search") as HTMLInputElement[];
  field!.focus();
  field!.value = words;
  field!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return field!;
}

export async function ready(mounted: Mounted): Promise<PdfReader> {
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.offerOutline(OUTLINE);
  return reader;
}

export function mountAt(
  engine: PdfEngine,
  size: string,
  options: Partial<Parameters<typeof mountFixture>[1]> = {},
): Mounted {
  const mounted = mountFixture(engine, {
    source: fixtureSource(PDF),
    ...options,
  });
  mounted.element.style.cssText = `position: fixed; inset: 0 auto auto 0; ${size}`;
  return mounted;
}

const EMPTY_NODE: ContentNode = {
  mount: () => ({ save: null, unmount: () => {} }),
};

export function addTab(
  mounted: Mounted,
  tab: {
    readonly node?: ContentNode;
    readonly marks?: readonly ThumbnailMark[];
  } = {},
): void {
  const { node = EMPTY_NODE, marks = [] } = tab;
  mounted.extensions.add(
    {
      id: "notes",
      attach: ({ reader }) => {
        reader.contribute("sidebar-tab", {
          ...oneOfEach(() => {}, node)["sidebar-tab"],
          thumbnailMarks: marks,
        });
      },
    },
    { host: null, subpath: null },
  );
}

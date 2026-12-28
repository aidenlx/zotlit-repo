import type { AnnotationRecord } from "#obsidian/annotation-repository/core/model.ts";
import { expect, it } from "vitest";

import type {
  AnnotationPosition,
  ResolvedAnnotationTypeName,
} from "@zotlit/db";

import { rowUnits } from "./units.ts";
import { writtenObject } from "./written-object.ts";

import { created } from "#core/unsent-annotation/model.ts";
import { randomAnnotationKey } from "#core/unsent-annotation/new-key.ts";

const PDF = "RGRPDF24";
const QUOTE = {
  kind: "pdf-rects",
  pageIndex: 0,
  rects: [[67.011_4, 612.638_4, 211.485_4, 620.770_4]],
} as const satisfies AnnotationPosition;

function written({
  type = "underline",
  position = QUOTE,
}: {
  readonly type?: ResolvedAnnotationTypeName;
  readonly position?: AnnotationPosition;
} = {}) {
  const record: AnnotationRecord = {
    key: "",
    type,
    text: "Scientific visualization",
    comment: "Two\nlines",
    color: "#FF6666",
    pageLabel: "1",
    sortIndex: "00000|000434|00180",
    tags: [],
    lock: null,
    parentKey: PDF,
    version: null,
    position,
  };
  const fields = rowUnits({ position: {} }, record);
  const identity = {
    key: randomAnnotationKey(PDF),
    target: "XmplSrv00Id1",
    attachmentKey: PDF,
    type,
  };
  return writtenObject(created(identity, fields), { kind: "create", fields });
}

it("puts annotationType before the fields that Zotero reads by it", () => {
  const names = Object.keys(written()).filter((name) =>
    name.startsWith("annotation"),
  );
  expect(names[0]).toBe("annotationType");
});

it.each([
  ["underline", true],
  ["note", false],
  ["image", false],
  ["ink", false],
  ["text", false],
] as const)("sends the quoted text of a %s: %s", (type, sends) => {
  expect("annotationText" in written({ type })).toBe(sends);
});

it("rounds the coordinates of a database row, on both pages", () => {
  const { annotationPosition } = written({
    position: {
      ...QUOTE,
      nextPageRects: [[1.000_49, 2.000_51, 3.5, 4.000_04]],
    },
  });
  expect(JSON.parse(annotationPosition!)).toEqual({
    pageIndex: 0,
    rects: [[67.011, 612.638, 211.485, 620.77]],
    nextPageRects: [[1, 2.001, 3.5, 4]],
  });
});

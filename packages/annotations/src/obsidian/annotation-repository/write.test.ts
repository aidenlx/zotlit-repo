import { expect, it } from "vitest";

import type { ResolvedAnnotationTypeName } from "@zotlit/db";
import type { LocalWrite } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";

import { editingCapabilityCopy } from "./capability-copy.ts";
import type { AnnotationDraft } from "./write.ts";
import {
  createRequest,
  geometryPatch,
  tagsPatch,
  writeFailureMessage,
} from "./write.ts";

const PERSONAL = { libraryType: "users", libraryID: 0 } as const;

const TARGET = { library: PERSONAL, key: "FDRFQ7C2", version: 12 };

const NOW = Temporal.Instant.from("2026-09-16T15:52:21Z");

const TOKEN = "0123456789abcdef0123456789abcdef";

const UNROUNDED = [
  [67.011_4, 612.638_4, 211.485_4, 620.770_4],
  [58.054_4, 601.980_4, 211.489_4, 610.112_4],
];

function draft(overrides: Partial<AnnotationDraft> = {}): AnnotationDraft {
  return {
    parentKey: "RGRPDF24",
    type: "underline",
    color: "#FF6666",
    comment: "",
    text: "Scientific visualization",
    pageLabel: "1",
    sortIndex: "00000|000434|00180",
    position: { pageIndex: 0, rects: UNROUNDED },
    ...overrides,
  };
}

function created(request: LocalWrite): Record<string, unknown> {
  if (request.endpoint !== "createItems") throw new Error(request.endpoint);
  const [object] = request.payload;
  return object!;
}

it("borrows the Editing Capability's own words where a failure has one", () => {
  const copy = editingCapabilityCopy(
    { kind: "read-only", reason: "library-read-only" },
    NOW,
  );

  const message = writeFailureMessage({ kind: "library-read-only" }, NOW);

  expect(message).toContain(copy.label);
  expect(message).toContain(copy.detail);
});

it("reads a replayed write token as the same thing a stale version is", () => {
  expect(writeFailureMessage({ kind: "write-token-used" }, NOW)).toBe(
    writeFailureMessage({ kind: "conflict" }, NOW),
  );
});

it("sends one object to the library's own items route, with a write token", () => {
  const request = createRequest(PERSONAL, draft(), TOKEN);

  expect(request.endpoint).toBe("createItems");
  expect(request.params).toEqual(PERSONAL);
  expect(request.idempotencyKey).toBe(TOKEN);
  expect(request.payload).toHaveLength(1);
});

it("puts annotationType first, because Zotero's own mapper walks the body", () => {
  expect(Object.keys(created(createRequest(PERSONAL, draft(), TOKEN)))[0]).toBe(
    "annotationType",
  );
});

it("carries no client key and no version, because Zotero generates the key", () => {
  const object = created(createRequest(PERSONAL, draft(), TOKEN));

  expect(object).not.toHaveProperty("key");
  expect(object).not.toHaveProperty("version");
});

it("sends the colour in lower case, which is the only form Zotero matches", () => {
  expect(
    created(createRequest(PERSONAL, draft({ color: "#FF6666" }), TOKEN))
      .annotationColor,
  ).toBe("#ff6666");
});

it("rounds the stored rects to three decimals, on both pages", () => {
  const object = created(
    createRequest(
      PERSONAL,
      draft({
        position: {
          pageIndex: 0,
          rects: UNROUNDED,
          nextPageRects: [[1.000_49, 2.000_51, 3.5, 4.000_04]],
        },
      }),
      TOKEN,
    ),
  );

  expect(JSON.parse(object.annotationPosition as string)).toEqual({
    pageIndex: 0,
    rects: [
      [67.011, 612.638, 211.485, 620.77],
      [58.054, 601.98, 211.489, 610.112],
    ],
    nextPageRects: [[1, 2.001, 3.5, 4]],
  });
});

it("sends an ink draft's width and strokes rounded, and no quoted text", () => {
  const object = created(
    createRequest(
      PERSONAL,
      draft({
        type: "ink",
        text: "",
        position: {
          pageIndex: 0,
          width: 2.000_4,
          paths: [[120.123_45, 610.987_65, 121.5, 612.000_49]],
        },
      }),
      TOKEN,
    ),
  );

  expect(object.annotationType).toBe("ink");
  expect(object).not.toHaveProperty("annotationText");
  expect(JSON.parse(object.annotationPosition as string)).toEqual({
    pageIndex: 0,
    width: 2,
    paths: [[120.123, 610.988, 121.5, 612]],
  });
});

it("sends a text draft's font size and rotation as given, rounding only its box", () => {
  const object = created(
    createRequest(
      PERSONAL,
      draft({
        type: "text",
        comment: "Two\nlines",
        text: "",
        position: {
          pageIndex: 0,
          fontSize: 10.123_45,
          rotation: 12.345_67,
          rects: [[120.123_45, 610.987_65, 180.5, 640.000_49]],
        },
      }),
      TOKEN,
    ),
  );

  expect(object.annotationType).toBe("text");
  expect(object).not.toHaveProperty("annotationText");
  expect(JSON.parse(object.annotationPosition as string)).toEqual({
    pageIndex: 0,
    fontSize: 10.123_45,
    rotation: 12.345_67,
    rects: [[120.123, 610.988, 180.5, 640]],
  });
});

it("leaves nextPageRects out of a quote that stayed on one page", () => {
  const object = created(createRequest(PERSONAL, draft(), TOKEN));

  expect(JSON.parse(object.annotationPosition as string)).not.toHaveProperty(
    "nextPageRects",
  );
});

it.each(["highlight", "underline"] satisfies ResolvedAnnotationTypeName[])(
  "sends the quoted text for a %s",
  (type) => {
    expect(
      created(createRequest(PERSONAL, draft({ type }), TOKEN)).annotationText,
    ).toBe("Scientific visualization");
  },
);

it.each([
  "note",
  "image",
  "ink",
  "text",
] satisfies ResolvedAnnotationTypeName[])(
  "sends no text for a %s, which Zotero refuses it on",
  (type) => {
    expect(
      created(createRequest(PERSONAL, draft({ type }), TOKEN)),
    ).not.toHaveProperty("annotationText");
  },
);

it("names the group library in the route a group Attachment's create takes", () => {
  expect(
    createRequest({ libraryType: "groups", libraryID: 12345 }, draft(), TOKEN)
      .params,
  ).toEqual({ libraryType: "groups", libraryID: 12345 });
});

function patched(request: LocalWrite): Record<string, unknown> {
  if (request.endpoint !== "updateItem") throw new Error(request.endpoint);
  return request.payload;
}

it("sends a Geometry Edit as one patch, the position a JSON string", () => {
  const request = geometryPatch(TARGET, "image", {
    position: {
      pageIndex: 1,
      rects: [[48.750_4, 395.509, 610.000_6, 743.723]],
    },
    sortIndex: "00001|001860|00047",
  });

  expect([request.endpoint, request.params]).toEqual([
    "updateItem",
    { ...PERSONAL, itemKey: "FDRFQ7C2" },
  ]);
  expect(patched(request)).toEqual({
    version: 12,
    annotationPosition:
      '{"pageIndex":1,"rects":[[48.75,395.509,610.001,743.723]]}',
    annotationSortIndex: "00001|001860|00047",
  });
});

it("writes an ink position's width and paths, rounded like rects", () => {
  const request = geometryPatch(TARGET, "ink", {
    position: {
      pageIndex: 0,
      width: 2.828_427,
      paths: [[203.571_4, 673.009_6, 204.45, 672.256]],
    },
    sortIndex: "00000|000067|00104",
  });

  expect(JSON.parse(patched(request).annotationPosition as string)).toEqual({
    pageIndex: 0,
    width: 2.828,
    paths: [[203.571, 673.01, 204.45, 672.256]],
  });
});

it.each(["highlight", "underline"] satisfies ResolvedAnnotationTypeName[])(
  "sends the new quoted text with a %s's Geometry Edit",
  (type) => {
    const request = geometryPatch(TARGET, type, {
      position: { pageIndex: 0, rects: UNROUNDED },
      sortIndex: "00000|000434|00180",
      text: "Scientific visualization is",
    });

    expect(patched(request).annotationText).toBe("Scientific visualization is");
  },
);

it.each([
  "note",
  "image",
  "ink",
  "text",
] satisfies ResolvedAnnotationTypeName[])(
  "sends no text with a %s's Geometry Edit, which Zotero refuses it on",
  (type) => {
    const request = geometryPatch(TARGET, type, {
      position: { pageIndex: 0, rects: UNROUNDED },
      sortIndex: "00000|000434|00180",
      text: "stray",
    });

    expect(patched(request)).not.toHaveProperty("annotationText");
  },
);

it("sends a tag change as the whole list, each tag with its type, beside the version", () => {
  const request = tagsPatch(TARGET, [
    { name: "probe-manual", type: 0 },
    { name: "probe-auto", type: 1 },
    { name: "probe-added", type: 0 },
  ]);

  expect([request.endpoint, request.params]).toEqual([
    "updateItem",
    { ...PERSONAL, itemKey: "FDRFQ7C2" },
  ]);
  expect(patched(request)).toEqual({
    version: 12,
    tags: [
      { tag: "probe-manual", type: 0 },
      { tag: "probe-auto", type: 1 },
      { tag: "probe-added", type: 0 },
    ],
  });
});

it("clears every tag with an empty list", () => {
  expect(patched(tagsPatch(TARGET, []))).toEqual({
    version: 12,
    tags: [],
  });
});

import { describe, expect, it } from "vitest";

import {
  formatAnnotationSubpath,
  parseAnnotationSubpath,
} from "./zt-annot-anchor.ts";

describe("formatAnnotationSubpath", () => {
  it.each([
    [
      "the page, the Annotation and the Attachment in this order",
      { page: 4, annotation: "ABCD2345", attachment: "EFGH6789" },
      "#page=4&zt-annotation=ABCD2345&zt-attachment=EFGH6789",
    ],
    [
      "the Anchor alone for an Annotation on no page",
      { annotation: "ABCD2345" },
      "#zt-annotation=ABCD2345",
    ],
    [
      "the Attachment alone, with a group library's Indexed Key whole",
      { attachment: "EFGH6789g5678" },
      "#zt-attachment=EFGH6789g5678",
    ],
    [
      "nothing when it is given nothing",
      { page: null, annotation: null, attachment: null },
      "",
    ],
    [
      "the page alone when the key is no Indexed Key",
      { page: 4, annotation: "not a key" },
      "#page=4",
    ],
  ])("writes %s", (_name, anchor, subpath) => {
    expect(formatAnnotationSubpath(anchor)).toBe(subpath);
  });
});

describe("parseAnnotationSubpath", () => {
  it.each([
    [
      "each part, with a group library's Indexed Key whole",
      "#page=4&zt-annotation=ABCD2345g5678&zt-attachment=EFGH6789",
      { page: 4, annotation: "ABCD2345g5678", attachment: "EFGH6789" },
    ],
    [
      "its own key beside the keys that Obsidian owns",
      "#page=4&selection=1,2,3,4&annotation=17R&zt-annotation=ABCD2345",
      { page: 4, annotation: "ABCD2345", attachment: null },
    ],
    [
      "a fragment without its leading hash",
      "page=4&zt-annotation=ABCD2345",
      { page: 4, annotation: "ABCD2345", attachment: null },
    ],
    [
      "no Annotation and no Attachment from keys that are no Indexed Key",
      "#page=4&zt-annotation=not a key&zt-attachment=not a key",
      { page: 4, annotation: null, attachment: null },
    ],
    [
      "no page from a page that is no number",
      "#page=last&zt-annotation=ABCD2345",
      { page: null, annotation: "ABCD2345", attachment: null },
    ],
    [
      "nothing from an absent fragment",
      null,
      { page: null, annotation: null, attachment: null },
    ],
  ])("reads %s", (_name, subpath, anchor) => {
    expect(parseAnnotationSubpath(subpath)).toEqual(anchor);
  });
});

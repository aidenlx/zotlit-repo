import { describe, expect, it } from "vitest";

import { noticeErrors } from "./notice.ts";

const NOTICE = `
  packages/a — our own package
  patches/lib@1.0.0.patch — lines of the package
  packages/a/src/vendor/ — from Zotero
  packages/a/src/port.ts, packages/a/src/sort.ts
                    — upstream (packages/upstream/src/port.ts)

  Copyright (c) 2018-2026 the Deno
  authors
`;
const files = [
  "patches/lib@1.0.0.patch",
  "packages/a/src/vendor/lib.js",
  "packages/a/src/port.ts",
  "packages/a/src/sort.ts",
  "packages/a/src/new.ts",
  "packages/a/assets/NOTICE.md",
  "packages/a/LICENSE",
];
const check = (path: string, text: string, notice = NOTICE) =>
  noticeErrors(notice, files, [{ path, text, license: "AGPL-3.0-or-later" }]);

describe("noticeErrors", () => {
  it.each([
    ["packages/a/src/new.ts", "// Copyright 2018-2026 the Deno authors."],
    ["packages/a/src/new.ts", "/* SPDX-License-Identifier: MPL-2.0 */"],
    ["packages/a/src/new.ts", " * Ported from owner/repo `src/a.ts`."],
    ["packages/a/src/new.ts", "// Adapted from owner/repo."],
    ["packages/a/assets/NOTICE.md", "The PDF is third-party content."],
    ["packages/a/LICENSE", "Copyright (c) 2018 Deno authors"],
  ])("reports %s, which NOTICE does not name, for %s", (path, text) => {
    expect(check(path, text).errors).toEqual([
      expect.stringContaining(`${path}:1 has a third-party attribution`),
    ]);
  });

  it.each([
    ["packages/a/src/vendor/lib.js", "// © 2018 the Deno authors, MIT."],
    ["packages/a/src/port.ts", "// Ported from owner/repo."],
    ["packages/a/src/sort.ts", "// Ported from owner/repo."],
    ["patches/lib@1.0.0.patch", "# Copyright 2018 the Deno authors."],
  ])("accepts %s, which NOTICE names", (path, text) => {
    expect(check(path, text)).toEqual({ attributions: 1, errors: [] });
  });

  it.each([
    ["// Original copyright: 1996-2019 Glyph & Cog, LLC.", "Glyph & Cog"],
    ["// © Fabian Hiller, MIT License.", "Fabian Hiller"],
    [" * Copyright (c) 2022 - present, Yusuke Wada and Hono", "Yusuke Wada"],
    ["// Copyright Joyent, Inc. and other Node contributors.", "Joyent"],
  ])("reports the holder that NOTICE omits in %s", (text, holder) => {
    expect(check("packages/a/src/port.ts", text).errors).toEqual([
      expect.stringContaining(`the copyright holder "${holder}"`),
    ]);
  });

  it.each([
    ["packages/a/src/new.ts", 'const text = "Copyright 2020 Someone";'],
    ["packages/a/src/new.ts", "// SPDX-License-Identifier: AGPL-3.0-or-later"],
    [
      "packages/a/src/new.ts",
      "** The author disclaims copyright to this code.",
    ],
    ["packages/a/LICENSE", "Copyright (c) 2026 aidenlx"],
    ["packages/a/LICENSE", "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE"],
  ])("finds no third-party attribution in %s: %s", (path, text) => {
    expect(check(path, text)).toEqual({ attributions: 0, errors: [] });
  });

  it("reports a path of NOTICE that does not exist", () => {
    expect(
      check("packages/a/src/new.ts", "", `${NOTICE}  apps/gone/src/old.ts\n`)
        .errors,
    ).toEqual(["NOTICE names apps/gone/src/old.ts, which does not exist."]);
  });
});

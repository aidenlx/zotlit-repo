import { describe, expect, it } from "vitest";

import { noticeErrors, isShippedSource } from "./notice.ts";

const NOTICE = `
  Library (https://github.com/owner/library) 1.0.0
    Copyright (c) 2018-2026 the Deno
    authors
`;
const check = (text: string, path = "packages/a/src/new.ts") =>
  noticeErrors(NOTICE, [{ path, text }]);

describe("noticeErrors", () => {
  it.each([
    ["// Original copyright: 1996-2019 Glyph & Cog, LLC.", "Glyph & Cog"],
    ["// © Fabian Hiller, MIT License.", "Fabian Hiller"],
    [" * Copyright (c) 2022 - present, Yusuke Wada and Hono", "Yusuke Wada"],
    ["// Copyright Joyent, Inc. and other Node contributors.", "Joyent"],
    [" * Ported from owner/other `src/a.ts`.", "owner/other"],
    ["// Adapted from https://github.com/owner/other/blob/a.ts", "owner/other"],
    ["// The function is adapted from Xpdf https://xpdf.test", "Xpdf"],
    ["// Adapted from `turndown` 7.", "turndown"],
    ["// The parser is adapted from citeproc-js 1.4.61.", "citeproc-js"],
    ["// The reader is copyright ©\n// Some Corporation.", "Some Corporation"],
  ])("reports the source that NOTICE omits in %s", (text, name) => {
    expect(check(text).errors).toEqual([
      expect.stringContaining(`packages/a/src/new.ts credits "${name}"`),
    ]);
  });

  it("reads each line of a license file", () => {
    expect(
      check("Copyright (c) 2018 Someone", "packages/a/LICENSE").errors,
    ).toHaveLength(1);
  });

  it("reports a foreign license with no holder", () => {
    expect(check("// SPDX-License-Identifier: MPL-2.0").errors).toEqual([
      expect.stringContaining("is under MPL-2.0"),
    ]);
  });

  it.each([
    "// SPDX-License-Identifier: MIT\n// Copyright 2018 the Deno authors.",
    "// Ported from owner/library `src/a.ts`.",
  ])("accepts a source that NOTICE names: %s", (text) => {
    expect(check(text)).toEqual({ attributions: 1, errors: [] });
  });

  it.each([
    "// Copyright (C) 2022-present AidenLx",
    "// SPDX-License-Identifier: AGPL-3.0-or-later",
    'const text = "Copyright 2020 Someone";',
    "** The author disclaims copyright to this code.",
  ])("finds no third-party source in %s", (text) => {
    expect(check(text)).toEqual({ attributions: 0, errors: [] });
  });
});

it.each([
  ["packages/a/src/new.ts", true],
  ["packages/a/LICENSE", true],
  ["packages/a/src/new.test.ts", false],
  ["packages/a/src/__fixtures__/new.ts", false],
  ["packages/a/scripts/new.ts", false],
  ["packages/a/src/types.d.ts", false],
  ["packages/a/AGENTS.md", false],
  ["packages/scripts/lib/new.ts", false],
  ["docs/new.ts", false],
])("isShippedSource(%s) is %s", (path, expected) => {
  expect(isShippedSource(path)).toBe(expected);
});

import { afterEach, describe, expect, it, vi } from "vitest";

import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";

import { renderProfile, SAMPLE_ITEMS } from "./index.ts";

const ETA_PROFILE = `---
id: reading
name: Reading
version: 1.0.0
contract: 2
filename: note
language: eta
---
# <%= zt.title %>
--- zotlit:annotation ---
<%= zt.text %>
`;

describe("an Eta Profile in the Workbench render", () => {
  const compiled = vi.spyOn(globalThis, "Function");
  afterEach(() => compiled.mockClear());

  it("compiles no Eta without the JavaScript Templates consent", () => {
    const result = renderProfile(ETA_PROFILE, SAMPLE_ITEMS[0]!);

    expect(
      compiled,
      "the render compiled Eta without the JavaScript Templates consent",
    ).not.toHaveBeenCalled();
    expect(
      result.diagnostics.map(({ message }) => message).join("\n"),
    ).toContain("JavaScript Templates");
  });

  it("renders it with the consent", () => {
    const result = renderProfile(ETA_PROFILE, SAMPLE_ITEMS[0]!, {
      javascript: grantJavaScriptTemplates(),
    });

    expect(result.diagnostics).toEqual([]);
    expect(compiled).toHaveBeenCalled();
  });

  it("names the field that replaces a removed one", () => {
    const { diagnostics } = renderProfile(
      ETA_PROFILE.replace("zt.title", "zt.libraryID"),
      SAMPLE_ITEMS[0]!,
      { javascript: grantJavaScriptTemplates() },
    );

    expect(diagnostics).toMatchObject([
      {
        code: "removed-field",
        params: { field: "libraryID", replacement: "groupID" },
      },
    ]);
  });
});

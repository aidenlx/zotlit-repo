import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { run } from "./__fixtures__/csl-xml.browser.ts";
import { CSL_FILES } from "./__fixtures__/csl-xml.browser.ts";

import { elementsOf } from "#__fixtures__/pandoc/csl-xml.ts";

it("reads the same elements as the stub of the other tests, and null from a file that is not well-formed", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/csl-xml.browser.ts"),
    name: "cslXmlTrial",
    marker: "CSL_XML_RESULT",
    timeoutMs: 60_000,
  })) as ReturnType<typeof run>;

  expect(report).toEqual(
    Object.entries(CSL_FILES).map(([name, xml]) => [name, elementsOf(xml)]),
  );
}, 90_000);

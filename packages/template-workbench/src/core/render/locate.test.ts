import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import { SAMPLE_ITEMS } from "./index.ts";
import { currentCallSite, currentSliceSite } from "./locate.ts";
import type { RenderDiagnostic } from "./result.ts";
import { ANNOTATION_LIST_PROFILE_SOURCE } from "./test-profiles.ts";

import { livePreview } from "#__fixtures__/view/preview/live-render.ts";

const render = livePreview();

describe("current repair call", () => {
  it("locates an unchanged failed section after edits and rejects changed or repeated source", async () => {
    const tag = "{% for annotation i zt.annotations %}";
    const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
      "{% for annotation in zt.annotations %}",
      tag,
    );
    const failure = (await render(source, SAMPLE_ITEMS[0]!)).diagnostics[0]!;
    const moved = source.replace(
      "# {{ zt.title }}",
      "Extra line\n# {{ zt.title }}",
    );
    expect(moved).not.toBe(source);
    expect(
      currentCallSite(failure, { source: moved, language: "liquid" }),
    ).toEqual({
      from: moved.indexOf(tag),
      to: moved.indexOf(tag) + tag.length,
    });
    expect(
      currentCallSite(failure, {
        source: ANNOTATION_LIST_PROFILE_SOURCE,
        language: "liquid",
      }),
    ).toBeUndefined();
    expect(
      currentCallSite(failure, {
        source: source + failure.sourceSite!.source,
        language: "liquid",
      }),
    ).toBeUndefined();
  });

  const diagnostic: RenderDiagnostic = {
    code: "missing-partial",
    params: { name: "details" },
    callSite: { from: 0, to: 22 },
  };
  const call = "{% render 'details' %}";

  it("keeps the first of several calls to the same missing partial", () => {
    expect(
      currentCallSite(diagnostic, {
        source: `${call}\n${call}`,
        language: "liquid",
      }),
    ).toEqual({ from: 0, to: 22 });
  });

  it("leaves removed and ambiguous resolved calls without a target", () => {
    expect(
      currentCallSite(diagnostic, { source: "Heading", language: "liquid" }),
    ).toBeUndefined();
    expect(
      currentCallSite(
        {
          code: "render-error",
          engine: { template: "details" },
          callSite: diagnostic.callSite,
        },
        { source: `${call}\n${call}`, language: "liquid" },
      ),
    ).toBeUndefined();
  });

  it("does not invent a target that the failed attempt did not verify", () => {
    expect(
      currentCallSite(
        { code: "missing-partial", params: { name: "details" } },
        { source: call, language: "liquid" },
      ),
    ).toBeUndefined();
  });
});

const ENTRIES = {
  evalRule: `  - key: broken
    value: {"$eval": "zt.nowhere.deep"}
    merge: replace`,
  spreadRule: `  - value: {"title": "kept", "kind": {"$eval": "zt.nowhere.deep"}}
    merge: replace`,
  unknownOperator: `  - key: broken
    value: {"$evl": "zt.title"}
    merge: replace`,
  liquidExpression: `  - key: broken
    expr: "zt.]title"
    merge: replace`,
  operatorMissingClause: `  - key: broken
    value: {"$let": {}}
    merge: replace`,
  operatorBranch: `  - key: broken
    value: {"$let": {"in": {"$eval": "zt.nowhere.deep"}}, "in": "safe"}
    merge: replace`,
};

async function entryFailure(rows: string): Promise<{
  diagnostic: RenderDiagnostic;
  expression: string;
}> {
  const source = ANNOTATION_LIST_PROFILE_SOURCE.replace(
    "---\n# {{ zt.title }}",
    `${rows}\n---\n# {{ zt.title }}`,
  );
  const { diagnostics } = await render(source, SAMPLE_ITEMS[0]!);
  const diagnostic = diagnostics.find(({ code }) => code === "property-error")!;
  const expression = regex("(?:value|expr): (?<held>.*)").exec(rows)!.groups
    .held;
  return { diagnostic, expression };
}

describe("current entry site", () => {
  it("marks the argument of the one operator a rule stopped inside", async () => {
    const { diagnostic, expression } = await entryFailure(ENTRIES.evalRule);

    const site = currentSliceSite(diagnostic, expression)!;
    expect(expression.slice(site.from, site.to)).toBe('"zt.nowhere.deep"');
  });

  it("marks the produced key a spread failed on, not the whole rule", async () => {
    const { diagnostic, expression } = await entryFailure(ENTRIES.spreadRule);

    const site = currentSliceSite(diagnostic, expression)!;
    expect(expression.slice(site.from, site.to)).toBe('"zt.nowhere.deep"');
  });

  it("marks the key itself where JSON-e knows no operator by that name", async () => {
    const { diagnostic, expression } = await entryFailure(
      ENTRIES.unknownOperator,
    );

    const site = currentSliceSite(diagnostic, expression)!;
    expect(expression.slice(site.from, site.to)).toBe('"$evl"');
  });

  it("marks the token a Liquid expression stopped on", async () => {
    const { diagnostic, expression } = await entryFailure(
      ENTRIES.liquidExpression,
    );

    const site = currentSliceSite(diagnostic, expression)!;
    expect(expression.slice(site.from, site.to)).toBe("title");
  });

  it("leaves an expression edited since the attempt unmarked", async () => {
    const { diagnostic } = await entryFailure(ENTRIES.liquidExpression);

    expect(currentSliceSite(diagnostic, '"zt.title"')).toBeUndefined();
  });

  it("keeps the whole rule where an operator is missing a clause", async () => {
    const { diagnostic, expression } = await entryFailure(
      ENTRIES.operatorMissingClause,
    );

    const site = currentSliceSite(diagnostic, expression)!;
    expect(expression.slice(site.from, site.to)).toBe('{"$let": {}}');
  });

  it("marks nothing where JSON-e reported a path through an operator", async () => {
    const { diagnostic, expression } = await entryFailure(
      ENTRIES.operatorBranch,
    );

    expect(diagnostic.sliceSite).toBeUndefined();
    expect(currentSliceSite(diagnostic, expression)).toBeUndefined();
  });

  it("drops the mark once the expression it read has been repaired", async () => {
    const { diagnostic, expression } = await entryFailure(ENTRIES.evalRule);

    expect(currentSliceSite(diagnostic, expression)).toBeDefined();
    expect(
      currentSliceSite(diagnostic, expression.replace("nowhere.deep", "title")),
    ).toBeUndefined();
  });

  it("marks nothing where the failure named no place", () => {
    expect(
      currentSliceSite({ code: "property-error" }, '{"$eval": "zt.title"}'),
    ).toBeUndefined();
  });
});

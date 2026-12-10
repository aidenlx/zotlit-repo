import { describe, expect, it } from "vitest";

import {
  credentialProblems,
  productProblems,
  releaseWorkflowProblems,
} from "./workflow.ts";

const isNew = (product: string) =>
  `\${{ needs.plan.outputs.${product} == 'true' }}`;
const publish = (product: string, condition = isNew(product)) => ({
  if: condition,
  steps: [
    {
      run: `pnpm release:publish ${product}`,
      env: { RELEASE_REPO_TOKEN: "${{ secrets.RELEASE_REPO_TOKEN }}" },
    },
  ],
});
const workflow = (products: readonly string[], jobs: object) =>
  JSON.stringify({
    jobs: {
      plan: {
        outputs: Object.fromEntries(
          products.map((name) => [name, `\${{ steps.plan.outputs.${name} }}`]),
        ),
      },
      verify: { if: products.map(isNew).join(" || ") },
      ...jobs,
    },
  });
const READER = workflow(["reader"], { reader: publish("reader") });

describe("productProblems", () => {
  const plugins = { reader: { app: "apps/reader" } };

  it("takes one product for each plugin", () => {
    expect(
      productProblems(plugins, {
        zotero: { app: "apps/zotero" },
        reader: { app: "apps/reader", plugin: "reader" },
      }),
    ).toEqual([]);
  });

  it("names a plugin with no product, and one whose product builds another app", () => {
    expect(productProblems(plugins, {})).toEqual([
      expect.stringContaining("PUBLISHED_PLUGINS.reader has 0 products"),
    ]);
    expect(
      productProblems(plugins, {
        reader: { app: "apps/obsidian", plugin: "reader" },
      }),
    ).toEqual([expect.stringContaining("name the same app")]);
  });
});

describe("releaseWorkflowProblems", () => {
  it("takes a job, a plan output and a verify condition for each product", () => {
    expect(releaseWorkflowProblems(READER, ["reader"])).toEqual([]);
  });

  it("names each place that lacks a new product", () => {
    expect(releaseWorkflowProblems(READER, ["reader", "notes"])).toEqual([
      expect.stringContaining("0 jobs publish notes"),
      expect.stringContaining("the job plan needs the output notes"),
      expect.stringContaining("the if of the job verify needs"),
    ]);
  });

  it("names a job copied from another product with its condition left as it was", () => {
    const copied = workflow(["reader", "notes"], {
      reader: publish("reader"),
      notes: publish("notes", isNew("reader")),
    });
    expect(releaseWorkflowProblems(copied, ["reader", "notes"])).toEqual([
      "the if of the job notes needs needs.plan.outputs.notes == 'true'.",
    ]);
  });

  it("names a job of a product that PRODUCTS does not have", () => {
    expect(releaseWorkflowProblems(READER, [])).toEqual([
      "the job reader publishes reader, which PRODUCTS does not have.",
    ]);
  });
});

describe("credentialProblems", () => {
  it("takes a credential in the env of a step", () => {
    expect(credentialProblems(READER)).toEqual([]);
  });

  it.each([
    "git push https://x:${{ secrets.RELEASE_REPO_TOKEN }}@github.com/a/b",
    "gh auth login --with-token ${{ github.token }}",
    'tool --token "$RELEASE_REPO_TOKEN"',
    "echo ${PUSH}",
  ])("refuses the command %s", (command) => {
    expect(
      credentialProblems(
        JSON.stringify({
          jobs: {
            a: {
              env: { PUSH: "${{ secrets.RELEASE_REPO_TOKEN }}" },
              steps: [{ run: command }],
            },
          },
        }),
      ),
    ).toEqual([expect.stringContaining("set the credential in the env")]);
  });
});

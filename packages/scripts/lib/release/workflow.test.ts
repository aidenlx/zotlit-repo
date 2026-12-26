import { describe, expect, it } from "vitest";

import { PACK_PAIRS } from "./lines.ts";
import {
  productProblems,
  releaseWorkflowProblems,
  runExpressionProblems,
  SHELL_RUN_VALUES,
} from "./workflow.ts";

const isNew = (product: string) =>
  `\${{ needs.plan.outputs.${product} == 'true' }}`;
const publish = (product: string, condition = isNew(product)) => ({
  needs: ["plan", "verify"],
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

  it("names a job that does not wait for the jobs its condition reads", () => {
    const text = workflow(["reader"], {
      reader: { ...publish("reader"), needs: "verify" },
    });
    expect(releaseWorkflowProblems(text, ["reader"])).toEqual([
      "the needs of the job reader lacks plan.",
    ]);
  });

  it.each(PACK_PAIRS)(
    "wants the job of $hostName to wait for a published $packName",
    ({ host, pack }) => {
      const products = [host, pack];
      const text = (own: object) =>
        workflow(products, {
          [host]: { ...publish(host), ...own },
          [pack]: publish(pack),
        });
      const needs = ["plan", "verify", pack];
      const after = {
        needs,
        if: `${isNew(host)} && needs.${pack}.result == 'success'`,
      };
      expect(releaseWorkflowProblems(text(after), products)).toEqual([]);
      for (const early of [{}, { needs }, { if: after.if }])
        expect(releaseWorkflowProblems(text(early), products)).toEqual([
          expect.stringContaining(`the job ${host} needs the job ${pack}`),
        ]);
    },
  );

  it("names a job of a product that PRODUCTS does not have", () => {
    expect(releaseWorkflowProblems(READER, [])).toEqual([
      "the job reader publishes reader, which PRODUCTS does not have.",
    ]);
  });
});

describe("runExpressionProblems", () => {
  const steps = (run: string) =>
    JSON.stringify({ jobs: { release: { steps: [{ run }] } } });

  it("takes a credential in the env of a step", () => {
    expect(runExpressionProblems(READER)).toEqual([]);
  });

  it("refuses each expression in release.yml, whatever it holds", () => {
    expect(
      runExpressionProblems(steps("echo ${{ github.sha }} ${{ env.X }}")),
    ).toHaveLength(2);
  });

  it("takes the named values in a shell, and a choice between two texts", () => {
    expect(
      runExpressionProblems(
        steps(
          "gh release edit ${{ steps.meta.outputs.version }} ${{ steps.meta.outputs.prerelease == 'true' && '--prerelease' || '' }}",
        ),
        SHELL_RUN_VALUES,
      ),
    ).toEqual([]);
  });

  it.each([
    "${{ secrets.RELEASE_REPO_TOKEN }}",
    "${{ github.token }}",
    "${{ github['token'] }}",
    "${{ env.GH_TOKEN }}",
    "${{ format('https://x:{0}@github.com', secrets.RELEASE_REPO_TOKEN) }}",
    "${{ toJSON(github) }}",
    "${{ github.sha && github.token }}",
  ])("refuses %s in a shell", (expression) => {
    expect(
      runExpressionProblems(steps(`tool ${expression}`), SHELL_RUN_VALUES),
    ).toEqual([
      expect.stringContaining("set the value in the env of the step"),
    ]);
  });
});

import { parse } from "yaml";

import { regex } from "@zotlit/config/regex";

import type { PackPair } from "./lines.ts";
import { PACK_PAIRS } from "./lines.ts";

export const RELEASE_WORKFLOW = ".github/workflows/release.yml";

interface Job {
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: { run?: string }[];
}

const PUBLISH = regex("\\brelease:publish\\s+([\\w-]+)", "g");

function publishedBy(job: Job | undefined): string[] {
  return (job?.steps ?? []).flatMap(({ run = "" }) =>
    [...run.matchAll(PUBLISH)].map(([, product = ""]) => product),
  );
}

export function productProblems(
  plugins: Readonly<Record<string, { app: string }>>,
  products: Readonly<Record<string, { app: string; plugin?: string }>>,
): string[] {
  return Object.entries(plugins).flatMap(([name, { app }]) => {
    const own = Object.values(products).filter(({ plugin }) => plugin === name);
    if (own.length !== 1)
      return [
        `PUBLISHED_PLUGINS.${name} has ${own.length} products: give it one product in PRODUCTS (packages/scripts/lib/release/lines.ts) with plugin: "${name}".`,
      ];
    return own[0]!.app === app
      ? []
      : [
          `PUBLISHED_PLUGINS.${name} builds ${app}, and its product in PRODUCTS builds ${own[0]!.app}: name the same app in both.`,
        ];
  });
}

export function releaseWorkflowProblems(
  text: string,
  products: readonly string[],
): string[] {
  const { jobs } = parse(text) as { jobs: Record<string, Job | undefined> };
  const problems: string[] = [];
  for (const product of products) {
    const isNew = `needs.plan.outputs.${product} == 'true'`;
    const own = Object.entries(jobs).filter(([, job]) =>
      publishedBy(job).includes(product),
    );
    if (own.length !== 1)
      problems.push(
        `${own.length} jobs publish ${product}: give it one job that runs pnpm release:publish ${product}.`,
      );
    for (const [name, job] of own) {
      if (!job?.if?.includes(isNew))
        problems.push(`the if of the job ${name} needs ${isNew}.`);
      for (const needed of ["plan", "verify"])
        if (![job?.needs].flat().includes(needed))
          problems.push(`the needs of the job ${name} lacks ${needed}.`);
    }
    for (const pair of PACK_PAIRS)
      if (product === pair.host)
        problems.push(...packFirstProblems(jobs, own, pair));
    if (
      jobs.plan?.outputs?.[product] !== `\${{ steps.plan.outputs.${product} }}`
    )
      problems.push(
        `the job plan needs the output ${product}: \${{ steps.plan.outputs.${product} }}.`,
      );
    if (!jobs.verify?.if?.includes(isNew))
      problems.push(`the if of the job verify needs ${isNew}.`);
  }
  for (const [name, job] of Object.entries(jobs))
    for (const product of publishedBy(job))
      if (!products.includes(product))
        problems.push(
          `the job ${name} publishes ${product}, which PRODUCTS does not have.`,
        );
  return problems;
}

function packFirstProblems(
  jobs: Readonly<Record<string, Job | undefined>>,
  hostJobs: readonly (readonly [string, Job | undefined])[],
  { hostName, pack: product, packName }: PackPair,
): string[] {
  const packJobs = Object.keys(jobs).filter((name) =>
    publishedBy(jobs[name]).includes(product),
  );
  return hostJobs.flatMap(([name, job]) =>
    packJobs
      .filter(
        (pack) =>
          ![job?.needs].flat().includes(pack) ||
          !job?.if?.includes(`needs.${pack}.result == 'success'`),
      )
      .map(
        (pack) =>
          `the job ${name} needs the job ${pack} and its result 'success': Obsidian must not offer a version of ${hostName} whose ${packName} is not out.`,
      ),
  );
}

export const SHELL_RUN_VALUES = [
  "github.sha",
  "steps.meta.outputs.name",
  "steps.meta.outputs.prerelease",
  "steps.meta.outputs.res_tag",
  "steps.meta.outputs.resources",
  "steps.meta.outputs.version",
] as const;

const EXPRESSION = regex("\\$\\{\\{([\\s\\S]*?)}}", "g");

function runSteps(node: unknown): string[] {
  if (typeof node !== "object" || node === null) return [];
  return (Object.entries(node) as [string, unknown][]).flatMap(([key, value]) =>
    key === "run" && typeof value === "string" ? [value] : runSteps(value),
  );
}

export function runExpressionProblems(
  text: string,
  allowed: readonly string[] = [],
): string[] {
  return runSteps(parse(text))
    .flatMap((run) => [...run.matchAll(EXPRESSION)])
    .filter(([, expression = ""]) =>
      expression
        .replaceAll(/'[^']*'/g, "")
        .split(/[\s=!&|]+/)
        .some((name) => name !== "" && !allowed.includes(name)),
    )
    .map(
      ([expression]) =>
        `a run step has ${expression} in its text: set the value in the env of the step, and let the command read it there.`,
    );
}

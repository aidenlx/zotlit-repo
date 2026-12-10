import { parse } from "yaml";

import { regex } from "@zotlit/config/regex";

export const GITHUB_DIR = ".github";
export const RELEASE_WORKFLOW = "workflows/release.yml";

interface Job {
  if?: string;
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
    for (const [name, job] of own)
      if (!job?.if?.includes(isNew))
        problems.push(`the if of the job ${name} needs ${isNew}.`);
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

const CREDENTIAL =
  /\$\{\{[^}]*(?:secrets\.(?:RELEASE_REPO_TOKEN|GITHUB_TOKEN)|github\.token)\b/;
const EXPANDED = regex("\\$\\{?(\\w+)", "g");

export function credentialProblems(text: string): string[] {
  const commands: string[] = [];
  const credentials = new Set([
    "RELEASE_REPO_TOKEN",
    "GITHUB_TOKEN",
    "GH_TOKEN",
  ]);
  const visit = (node: unknown, parent?: string): void => {
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node) as [string, unknown][]) {
      if (typeof value === "string") {
        if (key === "run") commands.push(value);
        if (parent === "env" && CREDENTIAL.test(value)) credentials.add(key);
      }
      visit(value, key);
    }
  };
  visit(parse(text));
  return commands.flatMap((command) => {
    const names = [...command.matchAll(EXPANDED)]
      .map(([, name = ""]) => name)
      .filter((name) => credentials.has(name));
    if (CREDENTIAL.test(command)) names.push("a credential expression");
    return names.map(
      (name) =>
        `a run step has ${name} in its text: set the credential in the env of the step, and let the tool read it there.`,
    );
  });
}

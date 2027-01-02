import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  checkGenerated,
  GENERATED_ARTIFACTS,
  UNGATED_GENERATORS,
} from "./generated-artifacts.ts";
import { getWorkspaceRoot } from "./package-roots.ts";
import { readConfig } from "./read-config.ts";

const root = await getWorkspaceRoot(import.meta.dirname);

function workspaceGenerators(): string[] {
  const manifests = ["apps", "packages"]
    .flatMap((group) =>
      readdirSync(join(root, group)).map((name) =>
        join(root, group, name, "package.json"),
      ),
    )
    .filter((path) => existsSync(path));
  return manifests.flatMap((path) => {
    const manifest = JSON.parse(readFileSync(path, "utf8")) as {
      readonly name: string;
      readonly scripts?: Readonly<Record<string, string>>;
    };
    return Object.keys(manifest.scripts ?? {})
      .filter((script) => script.startsWith("generate:"))
      .map((script) => `${manifest.name}#${script}`);
  });
}

function taskEdges(): { task: string; dependency: string }[] {
  return globSync("{apps,packages}/*/turbo.json", { cwd: root })
    .concat("turbo.json")
    .flatMap((path) => {
      const { name } = readConfig(
        join(root, dirname(path), "package.json"),
      ) as { readonly name: string };
      const { tasks } = readConfig(join(root, path)) as {
        readonly tasks: Readonly<
          Record<string, { readonly dependsOn?: readonly string[] }>
        >;
      };
      const qualified = (task: string) =>
        task.includes("#") ? task : `${name}#${task}`;
      return Object.entries(tasks).flatMap(([task, { dependsOn = [] }]) =>
        dependsOn.map((dependency) => ({
          task: qualified(task),
          dependency: qualified(dependency),
        })),
      );
    });
}

describe("the generator registry", () => {
  it("lets no other task run a generator of committed files, which the tasks beside it read", () => {
    const committed = new Set(
      GENERATED_ARTIFACTS.flat().map((artifact) => artifact.task),
    );
    expect(
      taskEdges()
        .filter(
          ({ task, dependency }) =>
            committed.has(dependency) && !committed.has(task),
        )
        .map(({ task, dependency }) => `${task} -> ${dependency}`),
      "remove these from dependsOn: the task reads the committed file",
    ).toEqual([]);
  });

  it("gates every generate script of the workspace, or names why it is not gated", () => {
    const gated = new Set(
      GENERATED_ARTIFACTS.flat().map((artifact) => artifact.task),
    );
    expect(
      workspaceGenerators().filter(
        (task) => !gated.has(task) && !Object.hasOwn(UNGATED_GENERATORS, task),
      ),
    ).toEqual([]);
  });
});

function runner(changes: Record<string, string>) {
  const tasks: string[][] = [];
  const compared: string[] = [];
  return {
    tasks,
    compared,
    regenerate: async (names: readonly string[]) => {
      tasks.push([...names]);
    },
    status: async (paths: readonly string[]) => {
      compared.push(...paths);
      return paths
        .filter((path) => changes[path])
        .map((path) => ` M ${path}`)
        .join("\n");
    },
  };
}

describe("checkGenerated", () => {
  const TABLE = "packages/zotero-reads/src/worker/web-api-machine.table.md";

  it("regenerates and compares every registered output on a code change, stage by stage", async () => {
    const run = runner({});
    await checkGenerated(run);
    expect(run.tasks).toEqual(
      GENERATED_ARTIFACTS.map((stage) =>
        stage.map((artifact) => artifact.task),
      ),
    );
    expect(run.compared).toEqual(
      GENERATED_ARTIFACTS.flat().flatMap((artifact) => artifact.paths),
    );
    expect(run.compared).toContain(TABLE);
    expect(run.compared).toContain(
      "packages/citations/src/__fixtures__/oracle/pandoc-3.15.json.br",
    );
  });

  it("fails a code change whose generated table differs from its source", async () => {
    const run = runner({ [TABLE]: "regenerated" });
    await expect(checkGenerated(run)).rejects.toThrow(TABLE);
  });
});

import type { WorkbenchHostDeps } from "#__fixtures__/view.ts";
import { Exit, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, expect, it, vi } from "vitest";

import { exitOf } from "@zotlit/obsidian-kit/__fixtures__/view-runner.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";

import type {
  CreateSharedPartialOptions,
  SharedPartialActions,
} from "./new-partial.ts";

import { openedPartialPrompt } from "#__fixtures__/partial-prompt.ts";
import { makeWorkbenchHost } from "#__fixtures__/view.ts";
import { workbenchOpens } from "#__fixtures__/workbench-opens.ts";
import { createSharedPartialEffect } from "#desktop/view/partial-command.ts";
import { TEMPLATE_WORKBENCH_VIEW_TYPE } from "#desktop/view/view.tsx";

let opens = workbenchOpens();
const origin = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
  updateHeader: vi.fn(),
  getContainer: () => opens.container,
});
const app = stubService<App>("App", {
  workspace: stubService<App["workspace"]>("Workspace", {}),
});

function actions(taken: readonly string[] = []) {
  return {
    getPartialNames: () => taken,
    createPartial: vi.fn(async (name: string) =>
      Object.assign(new TFile(), {
        path: `templates/zotlit-partial.${name}.md`,
      }),
    ),
  } satisfies SharedPartialActions;
}

function partialFlow(
  app: App,
  template: SharedPartialActions,
  options: CreateSharedPartialOptions = {},
) {
  const host = makeWorkbenchHost(
    {
      app,
      templates: stubService<WorkbenchHostDeps["templates"]>("Template", {
        ...template,
        getPartialDocuments: () => [],
        "compile-status-changed": Stream.empty,
      }),
    },
    { workspace: opens.workspace },
  );
  const runner = makeViewRunner(host.registry);
  host.own(async () => await runner[Symbol.asyncDispose]());
  const exit = exitOf(runner.run(createSharedPartialEffect(app, options)));
  return {
    result: exit.then((exit) => valueOr(exit, null)),
    exit,
    close: async () => await runner[Symbol.asyncDispose](),
  };
}
const createSharedPartial = (
  app: App,
  template: SharedPartialActions,
  options: CreateSharedPartialOptions = {},
) => partialFlow(app, template, options).result;

beforeEach(() => {
  opens = workbenchOpens();
});

it("folds the given name, names the file, and opens the partial in a split", async () => {
  using prompt = openedPartialPrompt();
  const template = actions();
  const flow = createSharedPartial(app, template, {
    name: "Venue line",
    from: origin,
  });
  (await prompt.opened).submit();

  await expect(flow).resolves.toBe("venue-line");
  expect(template.createPartial).toHaveBeenCalledWith("venue-line", {});
  expect(opens.opened).toHaveLength(1);
  const [{ from, ...open }] = opens.opened as [(typeof opens.opened)[number]];
  expect(from).toBe(origin);
  expect(open).toEqual({
    place: "split",
    type: TEMPLATE_WORKBENCH_VIEW_TYPE,
    state: { file: "templates/zotlit-partial.venue-line.md" },
  });
});

it.each([
  ["", "empty"],
  ["annotation", "reserved"],
  ["authors", "duplicate"],
  ["venue.line", "characters"],
])("refuses %j as %s and creates nothing", async (typed, refusal) => {
  using prompt = openedPartialPrompt();
  const template = actions(["authors"]);
  const flow = createSharedPartial(app, template, {});
  const modal = await prompt.opened;

  expect(modal.take(typed)).toBe(refusal);
  modal.submit();
  modal.close();
  await expect(flow).resolves.toBeNull();
  expect(template.createPartial).not.toHaveBeenCalled();
});

it("creates the partial from the last name typed, and leaves the workspace alone when the caller opens nothing", async () => {
  using prompt = openedPartialPrompt();
  const template = actions();
  const flow = createSharedPartial(app, template, {
    source: "{{ zt.authors }}",
    language: "eta",
    open: false,
  });
  const modal = await prompt.opened;
  expect(modal.take("author")).toBeNull();
  expect(modal.take("authors")).toBeNull();
  modal.submit();

  await expect(flow).resolves.toBe("authors");
  expect(template.createPartial).toHaveBeenCalledWith("authors", {
    source: "{{ zt.authors }}",
    language: "eta",
  });
  expect(opens.opened).toEqual([]);
});

it("closes the name prompt when its Workbench closes", async () => {
  using prompt = openedPartialPrompt();
  const template = actions();
  const flow = partialFlow(app, template);
  const modal = await prompt.opened;
  await flow.close();
  expect(modal.isOpen).toBe(false);
  expect(template.createPartial).not.toHaveBeenCalled();
  expect(Exit.hasInterrupts(await flow.exit)).toBe(true);
});

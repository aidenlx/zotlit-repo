import type { WorkbenchHostDeps } from "#__fixtures__/view.ts";
import { Exit, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, expect, it, vi } from "vitest";

import { exitOf } from "@zotlit/obsidian-kit/__fixtures__/view-runner.ts";
// @vitest-environment happy-dom
import { Modal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { CreateSharedPartialOptions } from "./new-partial.ts";
import type { SharedPartialActions } from "./new-partial.ts";

import {
  partialNameField as nameField,
  partialPromptButton as button,
} from "#__fixtures__/partial-prompt.ts";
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
        loaded: true,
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

let opened = Promise.withResolvers<Modal>();
const openModal = Object.getOwnPropertyDescriptor(Modal.prototype, "open")!
  .value as (this: Modal) => void;
vi.spyOn(Modal.prototype, "open").mockImplementation(function (this: Modal) {
  openModal.call(this);
  opened.resolve(this);
});

async function prompt(): Promise<Modal> {
  const modal = await opened.promise;
  expect(Modal.instances).toEqual([modal]);
  modal.onOpen();
  return modal;
}

beforeEach(() => {
  Modal.instances.length = 0;
  opened = Promise.withResolvers<Modal>();
  opens = workbenchOpens();
});

it("folds the typed name, names the file, and opens the partial in a split", async () => {
  const template = actions();
  const flow = createSharedPartial(app, template, {
    name: "Venue line",
    from: origin,
  });
  const modal = await prompt();

  expect(nameField(modal).getValue()).toBe("Venue line");
  expect(modal.contentEl.textContent).toContain(
    m.partial_new_file({ file: "zotlit-partial.venue-line.md" }),
  );

  button(modal, m.partial_new_action()).click();
  modal.onClose();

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
  ["annotation", (name: string) => m.partial_name_reserved({ name })],
  ["citation", (name: string) => m.partial_name_reserved({ name })],
  ["authors", (name: string) => m.partial_name_duplicate({ name })],
  ["venue.line", () => m.partial_name_characters()],
])("refuses %s with a message and creates nothing", async (typed, message) => {
  const template = actions(["authors"]);
  const flow = createSharedPartial(app, template, {});
  const modal = await prompt();

  nameField(modal).type(typed);
  expect(modal.contentEl.textContent).toContain(message(typed));

  button(modal, m.partial_new_action()).click();
  expect(template.createPartial).not.toHaveBeenCalled();
  expect(modal.isOpen).toBe(true);

  modal.onClose();
  await expect(flow).resolves.toBeNull();
  expect(template.createPartial).not.toHaveBeenCalled();
});

it("leaves the workspace alone when the caller opens nothing", async () => {
  const template = actions();
  const flow = createSharedPartial(app, template, {
    name: "authors",
    source: "{{ zt.authors }}",
    language: "eta",
    open: false,
  });
  const modal = await prompt();
  button(modal, m.partial_new_action()).click();
  modal.onClose();

  await expect(flow).resolves.toBe("authors");
  expect(template.createPartial).toHaveBeenCalledWith("authors", {
    source: "{{ zt.authors }}",
    language: "eta",
  });
  expect(opens.opened).toEqual([]);
});

it("answers null when the reader dismisses the prompt", async () => {
  const template = actions();
  const flow = createSharedPartial(app, template, {});
  const modal = await prompt();
  modal.onClose();

  await expect(flow).resolves.toBeNull();
  expect(template.createPartial).not.toHaveBeenCalled();
});

it("closes the name prompt when its Workbench closes", async () => {
  const template = actions();
  const flow = partialFlow(app, template);
  const modal = await prompt();
  await flow.close();
  expect(modal.isOpen).toBe(false);
  expect(template.createPartial).not.toHaveBeenCalled();
  expect(Exit.hasInterrupts(await flow.exit)).toBe(true);
});

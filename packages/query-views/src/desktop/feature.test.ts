// @vitest-environment happy-dom
import { Events } from "obsidian";
import { expect, it } from "vitest";

import type { FeatureContext } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { queryViews } from "./feature.ts";

import { QUERY_FILE_EXTENSION } from "#core/query-view/query-file.ts";
import { QUERY_FILE_VIEW_TYPE } from "#obsidian/query-view/file-view.ts";

const anything: unknown = new Proxy(() => {}, {
  get: (_target, key) =>
    key === "then" || typeof key === "symbol" ? undefined : anything,
  apply: () => anything,
  construct: () => anything as object,
});

it("registers the Query Block, the Query File view and the Query File menus once on desktop", () => {
  const views: string[] = [];
  const extensions: string[][] = [];
  const blocks: string[] = [];
  const recorders: Record<string | symbol, unknown> = {
    registerView: (type: string) => {
      views.push(type);
    },
    registerExtensions: (list: string[]) => {
      extensions.push(list);
    },
    registerMarkdownCodeBlockProcessor: (language: string) => {
      blocks.push(language);
    },
    addCommand: (command: unknown) => command,
  };
  const plugin = new Proxy(recorders, {
    get: (target, key) => target[key] ?? anything,
  });
  const app = new Proxy(
    { workspace: Object.assign(new Events(), { onLayoutReady: () => {} }) },
    {
      get: (target, key) => {
        const member: unknown = Reflect.get(target, key);
        return member ?? anything;
      },
    },
  );
  const fakeContext: object = {
    plugin,
    app,
    bridge: anything,
    runtime: anything,
    read: () => anything,
    handlesOf: () => queryViews.handles(context),
  };
  const context = fakeContext as FeatureContext;

  const menus = queryViews.onload(context);

  expect(views.filter((type) => type === QUERY_FILE_VIEW_TYPE)).toHaveLength(1);
  expect(
    extensions.filter((list) => list.includes(QUERY_FILE_EXTENSION)),
  ).toHaveLength(1);
  expect(
    blocks.filter((language) => language === QUERY_FILE_EXTENSION),
  ).toHaveLength(1);
  expect(menus?.fileMenu?.["query-file"]).toBeTypeOf("function");
  expect(menus?.folderMenu?.["query-file"]).toBeTypeOf("function");
});

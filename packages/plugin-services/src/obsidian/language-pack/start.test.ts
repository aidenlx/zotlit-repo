import type { App } from "obsidian";
import { afterEach, expect, it } from "vitest";

import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import { startI18n } from "./start.ts";

afterEach(() => resetMockPlatform());

it("keys the Language Pack by the version of the running build, not the older one of a repaired manifest", () => {
  setMockPlatform({ isWin: false, isMacOS: true });
  const app = stubService<App>("App", {
    appId: "thesis",
    loadLocalStorage: () => null,
    saveLocalStorage: () => {},
    vault: stubService<App["vault"]>("Vault", { getName: () => "Thesis" }),
    internalPlugins: stubService<App["internalPlugins"]>("InternalPlugins", {}),
  });
  const plugin = {
    app,
    version: "2.3.0",
    manifest: { name: "ZotLit", version: "2.2.6" },
  };
  const startup = startI18n(plugin, {
    catalog,
    runtime,
    namespace: "zotlit",
    repository: "aidenlx/zotlit",
  });
  expect(startup.pluginVersion).toBe("2.3.0");
});

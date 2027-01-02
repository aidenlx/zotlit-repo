import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  capacitorBridge,
  cloudContractClient,
  companionRoutePath,
  fileMenu,
  libraryLogSink,
  localServerHttp,
  vaultFileBytes,
  wasiShim,
  zoteroProfile,
  zoteroServerEndpoints,
  zoteroWrites,
} from "./oxlint-plugin-owners.ts";

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const filename = join(import.meta.dirname, "../annotations/src/probe.ts");
const repo = join(import.meta.dirname, "../..");
const owned = [{ messageId: "owned" }];

tester.run("file-menu", fileMenu, {
  valid: [
    {
      code: 'import { registerFileMenu } from "@zotlit/plugin-services/obsidian/file-menu.ts";\nregisterFileMenu(plugin, [segment]);',
      filename,
    },
    { code: 'app.workspace.on("editor-menu", handler);', filename },
    { code: 'app.workspace.on("files-menu", handler);', filename },
    {
      code: 'plugin.registerEvent(app.workspace.on("file-menu", handler));',
      filename: join(
        repo,
        "packages/plugin-services/src/obsidian/file-menu.ts",
      ),
    },
  ],
  invalid: [
    {
      code: 'plugin.registerEvent(app.workspace.on("file-menu", handler));',
      filename,
      errors: owned,
    },
    { code: "workspace.on(`file-menu`, handler);", filename, errors: owned },
    {
      code: 'const EVENT = "file-menu";\nworkspace.on(EVENT, handler);',
      filename,
      errors: owned,
    },
    {
      code: 'obsidianEvents(workspace, ["file-menu"]);',
      filename,
      errors: owned,
    },
    {
      code: "yield* workspace.onFileMenu(handler);",
      filename,
      errors: owned,
    },
    {
      code: "const { onFileMenu } = workspace;",
      filename,
      errors: owned,
    },
    { code: 'workspace["onFileMenu"](handler);', filename, errors: owned },
    {
      code: 'plugin.registerEvent(app.workspace.on("file-menu", handler));',
      filename: join(
        repo,
        "packages/plugin-services/src/obsidian/file-menu.tsx",
      ),
      errors: owned,
    },
  ],
});

tester.run("library-log-sink", libraryLogSink, {
  valid: [
    {
      code: 'import { logLibrary } from "@zotlit/shared/logging";\nlogLibrary(input);',
      filename,
    },
    {
      code: "export const setLibraryLogSink = (next) => {\n  sink = next;\n};",
      filename,
    },
  ],
  invalid: [
    {
      code: 'import { setLibraryLogSink } from "@zotlit/shared/logging";\nsetLibraryLogSink(sink);',
      filename,
      errors: [...owned, ...owned],
    },
    {
      code: 'import { setLibraryLogSink as install } from "@zotlit/shared/logging";',
      filename,
      errors: owned,
    },
    {
      code: 'import * as logging from "@zotlit/shared/logging";\nlogging.setLibraryLogSink(sink);',
      filename,
      errors: owned,
    },
    {
      code: 'export { setLibraryLogSink } from "@zotlit/shared/logging";',
      filename,
      errors: owned,
    },
    {
      code: 'logging["setLibraryLogSink"](sink);',
      filename,
      errors: owned,
    },
  ],
});

tester.run("cloud-contract-client", cloudContractClient, {
  valid: [
    {
      code: 'import { PRICING_URL } from "@zotlit/cloud-contract";',
      filename,
    },
    {
      code: "HttpApiClient.make(ZotlitApi);",
      filename: join(repo, "packages/account/src/core/api.ts"),
    },
    {
      code: "HttpApiClient.make(ZotlitApi);",
      filename: join(repo, "packages/cloud-testing/src/api.ts"),
    },
  ],
  invalid: [
    {
      code: 'import { ZotlitApi } from "@zotlit/cloud-contract";\nHttpApiClient.makeWith(ZotlitApi, options);',
      filename,
      errors: [...owned, ...owned],
    },
    {
      code: 'import { ZotlitApi as Api } from "@zotlit/cloud-contract";',
      filename,
      errors: owned,
    },
    {
      code: 'import * as Contract from "@zotlit/cloud-contract";\nHttpApiClient.make(Contract.ZotlitApi);',
      filename,
      errors: owned,
    },
    {
      code: "HttpApiClient.make(Contract[`ZotlitApi`]);",
      filename,
      errors: owned,
    },
    {
      code: 'import { FilesGroup } from "@zotlit/cloud-contract";',
      filename,
      errors: owned,
    },
    {
      code: "HttpApiClient.make(ZotlitApi);",
      filename: join(repo, "packages/account/src/core/api.tsx"),
      errors: owned,
    },
  ],
});

tester.run("zotero-profile", zoteroProfile, {
  valid: [
    {
      code: 'const line = `user_pref(${JSON.stringify(name)}, false);`;\nspawn(zotero, ["--profile", dir]);',
      filename: join(repo, "packages/scripts/lib/zotero-profile.ts"),
    },
    {
      code: "const USER_PREF = regex('^user_pref\\\\((?<key>.+)\\\\);$');",
      filename,
    },
  ],
  invalid: [
    {
      code: 'spawn(zotero, ["-profile", dir, "-datadir", data]);',
      filename,
      errors: owned,
    },
    {
      code: 'const args = ["--purgecaches", "--new-instance", "--profile", dir];',
      filename,
      errors: owned,
    },
    {
      code: `const QUIET = ['user_pref("extensions.zotero.firstRun2", false);'];`,
      filename,
      errors: owned,
    },
    {
      code: "const lines = Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`);",
      filename,
      errors: owned,
    },
  ],
});

tester.run("vault-file-bytes", vaultFileBytes, {
  valid: [
    {
      code: 'import { openVaultFile } from "@zotlit/obsidian-kit/obsidian-vault-file.ts";\nawait openVaultFile(app, path, options);',
      filename,
    },
    { code: "await app.vault.adapter.read(path);", filename },
    {
      code: "fetch(adapter.getResourcePath(path));\nawait adapter.fsPromises.open(path);",
      filename: join(repo, "packages/obsidian-kit/src/obsidian-vault-file.ts"),
    },
  ],
  invalid: [
    {
      code: "const response = await fetch(app.vault.adapter.getResourcePath(path));",
      filename,
      errors: owned,
    },
    {
      code: "const handle = await adapter.fsPromises.open(path);",
      filename,
      errors: owned,
    },
    {
      code: "const bytes = await app.vault.readBinary(file);",
      filename,
      errors: owned,
    },
  ],
});

tester.run("capacitor-bridge", capacitorBridge, {
  valid: [
    {
      code: 'import { capacitorPlugins } from "@zotlit/obsidian-mobile/capacitor.ts";\ncapacitorPlugins().Filesystem.rmdir(folder);',
      filename: join(repo, "packages/host-files/src/mobile/share-sheet.ts"),
    },
    {
      code: "(window as typeof window & MobilePage).Capacitor.Plugins;",
      filename: join(repo, "packages/obsidian-mobile/src/capacitor.ts"),
    },
  ],
  invalid: [
    {
      code: "const browser = page.Capacitor?.Plugins?.Browser;",
      filename,
      errors: owned,
    },
    {
      code: "const nativeHttp = ({ Capacitor }) => Capacitor?.Plugins;",
      filename,
      errors: [...owned, ...owned],
    },
    {
      code: 'const onPhone = "Capacitor" in window;',
      filename,
      errors: owned,
    },
    {
      code: "declare global {\n  interface Window {\n    readonly Capacitor: { readonly Plugins: Plugins };\n  }\n}",
      filename: join(repo, "packages/host-files/src/mobile/share-sheet.ts"),
      errors: owned,
    },
  ],
});

tester.run("wasi-shim", wasiShim, {
  valid: [
    {
      code: 'import { WASI } from "@bjorn3/browser_wasi_shim";',
      filename: join(repo, "apps/pandoc-pack/src/worker/runtime.ts"),
    },
  ],
  invalid: [
    {
      code: 'import { WASI } from "@bjorn3/browser_wasi_shim";',
      filename: join(repo, "packages/citations/src/core/pandoc/probe.ts"),
      errors: owned,
    },
    {
      code: 'const { WASI } = await import("@bjorn3/browser_wasi_shim/dist/index.js");',
      filename: join(repo, "apps/pandoc-pack/scripts/probe.ts"),
      errors: owned,
    },
  ],
});

tester.run("zotero-server-endpoints", zoteroServerEndpoints, {
  valid: [
    {
      code: "const endpoints = Zotero.Server.Endpoints as Record<string, unknown>;",
      filename: join(repo, "apps/zotero/src/kit/companion-api.ts"),
    },
    {
      code: "const pref = Zotero.Prefs.get('extensions.zotlit.notify', true);",
      filename,
    },
  ],
  invalid: [
    {
      code: 'Zotero.Server.Endpoints["/zotlit/v1/files/download"] = handler;',
      filename,
      errors: owned,
    },
    {
      code: 'const endpoints = Zotero["Server"].Endpoints;',
      filename,
      errors: owned,
    },
  ],
});

tester.run("companion-route-path", companionRoutePath, {
  valid: [
    {
      code: 'export const COMPANION_API_PREFIX = "/zotlit/v1";',
      filename: join(repo, "packages/protocol/src/companion-api.ts"),
    },
    {
      code: 'export const OBSIDIAN_API_PREFIX = "/zotlit/v1";',
      filename: join(repo, "packages/protocol/src/obsidian-api.ts"),
    },
    {
      code: 'const link = "obsidian://zotlit/open?item=42";',
      filename,
    },
    {
      code: "return `/zotlit/${vaultId}`;",
      filename: join(repo, "packages/zotero-reads/src/client/web-worker.ts"),
    },
  ],
  invalid: [
    {
      code: 'fetch("/zotlit/files/download", { method: "POST" });',
      filename,
      errors: owned,
    },
    {
      code: "const route = `/zotlit/v1/paper-details/undo`;",
      filename,
      errors: owned,
    },
  ],
});

tester.run("local-server-http", localServerHttp, {
  valid: [
    {
      code: 'import { createServer } from "node:http";\ncreateServer(handler);',
      filename: join(
        repo,
        "packages/plugin-services/src/desktop/local-server/listen.ts",
      ),
    },
    {
      code: "const listener: RequestListener = (incoming, outgoing) => {};",
      filename: join(
        repo,
        "packages/plugin-services/src/desktop/local-server/node-http-server.ts",
      ),
    },
    {
      code: "HttpRouter.toWebHandler(appLayer);",
      filename: join(
        repo,
        "packages/plugin-services/src/desktop/local-server/obsidian-api.ts",
      ),
    },
  ],
  invalid: [
    {
      code: 'import { createServer } from "node:http";\ncreateServer(handler).listen(9091);',
      filename: join(repo, "packages/plugin-services/src/desktop/probe.ts"),
      errors: [...owned, ...owned],
    },
    {
      code: "const listener: RequestListener = (incoming, outgoing) => {};",
      filename: join(repo, "apps/obsidian/src/obsidian/probe.ts"),
      errors: owned,
    },
    {
      code: "HttpRouter.toHttpEffect(routes, { guard });",
      filename: join(repo, "apps/obsidian/src/obsidian/probe.ts"),
      errors: owned,
    },
  ],
});

tester.run("zotero-writes", zoteroWrites, {
  valid: [
    {
      code: "const { version } = yield* links.attach(file, paper);\nyield* connectLocal(api);",
      filename,
    },
    ...["local.ts", "online.ts"].map((name) => ({
      code: "api.authorizedSend(request);\nclient.webWrite.writeItems(request);",
      filename: join(
        repo,
        "packages/plugin-services/src/obsidian/zotero-writes",
        name,
      ),
    })),
  ],
  invalid: [
    {
      code: "const { authorizedSend: send } = api;",
      filename,
      errors: owned,
    },
    {
      code: "yield* ask(({ webWrite }) => webWrite.writeItems(request));",
      filename,
      errors: [...owned, ...owned],
    },
    {
      code: "client.localWrite.updateItem(request);",
      filename: join(
        repo,
        "packages/plugin-services/src/obsidian/zotero-writes/paper-links.ts",
      ),
      errors: owned,
    },
  ],
});

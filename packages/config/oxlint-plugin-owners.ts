import { sep } from "node:path";

import type { AstNode, Rule } from "./oxlint-ast.ts";

interface Owned {
  readonly description: string;
  /** Paths, from the repository root, of the files and of the folders (with a trailing `/`) that own the API. */
  readonly owners: readonly string[];
  /** When set, the rule reports only files inside these folders (with a trailing `/`). */
  readonly folders?: readonly string[];
  readonly message: string;
  /** Names that reach the owned API, in any position but their own declaration, and as a string (a computed member). */
  readonly names?: readonly string[];
  /** Strings that name the owned API, as a literal or a template with no expression. */
  readonly strings?: readonly string[];
  readonly stringPrefixes?: readonly string[];
  /** Member chains that reach the owned API, such as `Zotero.Server.Endpoints`. */
  readonly chains?: readonly string[];
}

const declares = (node: AstNode) =>
  node.parent?.type === "VariableDeclarator" &&
  (node.parent as AstNode & { id?: AstNode }).id === node;

function memberChain(node: AstNode | undefined): string | null {
  if (node?.type === "Identifier" && typeof node.name === "string")
    return node.name;
  if (node?.type !== "MemberExpression" || node.object === undefined)
    return null;
  const object = memberChain(node.object);
  if (object === null) return null;
  if (
    !node.computed &&
    node.property?.type === "Identifier" &&
    typeof node.property.name === "string"
  )
    return `${object}.${node.property.name}`;
  if (
    node.computed &&
    node.property?.type === "Literal" &&
    typeof node.property.value === "string"
  )
    return `${object}.${node.property.value}`;
  return null;
}

/** A rule that reports every use of an API outside the files that own it. */
function owned({
  description,
  owners,
  folders = [],
  message,
  names = [],
  strings = [],
  stringPrefixes = [],
  chains = [],
}: Owned): Rule {
  return {
    meta: {
      type: "problem",
      docs: { description },
      messages: { owned: message },
      schema: [],
    },
    create(context) {
      const filename = context.filename.split(sep).join("/");
      if (
        context.filename === import.meta.filename ||
        (folders.length > 0 &&
          !folders.some((folder) => filename.includes(`/${folder}`))) ||
        owners.some((owner) =>
          owner.endsWith("/")
            ? filename.includes(`/${owner}`)
            : filename.endsWith(`/${owner}`),
        )
      )
        return {};
      // An import or export specifier with no alias holds its name twice, at one place.
      const reported = new Set<number>();
      const values = new Set([...names, ...strings]);
      const starts = (text: string) =>
        stringPrefixes.some((prefix) => text.trimStart().startsWith(prefix));
      const report = (node: AstNode) => {
        const { start } = node as AstNode & { start: number };
        if (reported.has(start)) return;
        reported.add(start);
        context.report({ node: node as never, messageId: "owned" });
      };
      return {
        Identifier(node) {
          if (names.includes(node.name) && !declares(node)) report(node);
        },
        MemberExpression(node) {
          const chain = memberChain(node);
          if (chain !== null && chains.includes(chain)) report(node);
        },
        Literal(node) {
          if (
            typeof node.value === "string" &&
            (values.has(node.value) || starts(node.value))
          )
            report(node);
        },
        TemplateLiteral(node) {
          const [quasi] = node.quasis;
          const text = quasi?.value.cooked;
          if (
            text != null &&
            ((node.expressions.length === 0 && values.has(text)) ||
              starts(text))
          )
            report(node);
        },
      };
    },
  };
}

export const fileMenu = owned({
  description:
    "Report a `file-menu` listener outside registerFileMenu: the event name in a literal, or Workspace.onFileMenu.",
  message:
    "Give the entries as a FileMenuSegment to registerFileMenu (@zotlit/plugin-services/obsidian/file-menu.ts), the one `file-menu` listener of a host: a second listener adds its rows out of the host's order and reads the file context again.",
  owners: [
    "packages/plugin-services/src/obsidian/file-menu.ts",
    "packages/obsidian-kit/src/obsidian-workspace.ts",
  ],
  names: ["onFileMenu"],
  strings: ["file-menu"],
});

export const libraryLogSink = owned({
  description:
    "Report setLibraryLogSink outside the app modules that install the library log sink.",
  message:
    "Only the app installs the library log sink (effect-log.ts and worker/effect-log-port.ts of @zotlit/plugin-kernel); library code logs with logLibrary. A sink that a library installs replaces the app's sink, and the app's logs go missing.",
  owners: [
    "packages/plugin-kernel/src/effect-log.ts",
    "packages/plugin-kernel/src/worker/effect-log-port.ts",
  ],
  names: ["setLibraryLogSink"],
});

export const cloudContractClient = owned({
  description:
    "Report ZotlitApi of the ZotLit Cloud contract, or one of its groups, outside the client module of @zotlit/account.",
  message:
    "Call an endpoint of ZotlitApi (the account, files and WebDAV credentials groups of ZotLit Cloud) in packages/account/src/core/api.ts: its client adds the access token and reads each refusal of ZotLit Cloud. The OAuth endpoints (OAuthApi) have their own requests in packages/device-grant/src/oauth-requests.ts.",
  owners: ["packages/cloud-testing/", "packages/account/src/core/api.ts"],
  names: ["ZotlitApi", "AccountGroup", "FilesGroup", "WebdavCredentialsGroup"],
});

export const zoteroProfile = owned({
  description:
    "Report a line of a Zotero prefs file (`user_pref(`) or a Zotero launch argument (`-profile`, `--profile`) outside the module that owns Zotero profiles.",
  message:
    "Make and start a Zotero profile through packages/scripts/lib/zotero-profile.ts (@zotlit/scripts/zotero-profile): createZoteroProfile, prepareZoteroProfile and launchZotero. They give it the prefs that keep Zotero from opening its start page in the browser and from showing the upgrade banner. For a profile to try something in, run `pnpm zotero-profile open <name>`.",
  owners: ["packages/scripts/lib/zotero-profile.ts"],
  strings: ["-profile", "--profile"],
  stringPrefixes: ["user_pref("],
});

export const vaultFileBytes = owned({
  description:
    "Report `getResourcePath`, `fsPromises` and `readBinary` of the Obsidian vault outside the module that reads the bytes of a vault file.",
  message:
    "Read the bytes of a vault file through packages/obsidian-kit/src/obsidian-vault-file.ts (@zotlit/obsidian-kit/obsidian-vault-file.ts): openVaultFile for a file that can change while it is open, vaultFileRanges for one that its reader checks by a hash. It reads through Node on desktop, and on Obsidian Mobile it takes turns on the local server, which can mix up two range requests at once. When a URL of getResourcePath only shows the file, such as the `src` of an image, disable this line and say so.",
  owners: ["packages/obsidian-kit/src/obsidian-vault-file.ts"],
  names: ["getResourcePath", "fsPromises", "readBinary"],
});

export const capacitorBridge = owned({
  description:
    "Report a read of the global `Capacitor` of Obsidian Mobile outside the module that types its plugins.",
  message:
    "Capacitor exists only on Obsidian Mobile. Put the code that needs it in a `src/mobile/` file, behind a service that each host supplies, and call capacitorPlugins() of packages/obsidian-mobile/src/capacitor.ts there; copy packages/host-files.",
  owners: [
    "packages/obsidian-mobile/src/capacitor.ts",
    "packages/obsidian-kit/src/platform.ts",
  ],
  names: ["Capacitor"],
});

export const zoteroServerEndpoints = owned({
  description:
    "Report `Zotero.Server.Endpoints` outside the Companion API adapter.",
  message:
    "Register the routes of CompanionApi through layerCompanionApi in apps/zotero/src/kit/companion-api.ts: HttpApiBuilder answers them, and the adapter registers their paths on Zotero.Server.Endpoints. A second endpoint bypasses the bearer token, the client version header and the problem shape.",
  owners: ["apps/zotero/src/kit/companion-api.ts"],
  chains: ["Zotero.Server.Endpoints"],
});

export const companionRoutePath = owned({
  description:
    "Report a string that starts with `/zotlit/` outside the CompanionApi and ObsidianApi contracts.",
  message:
    "Declare each route of CompanionApi in packages/protocol/src/companion-api.ts and of ObsidianApi in packages/protocol/src/obsidian-api.ts, and call it through its HttpApiClient: a second path literal drifts from the contract and its OpenAPI document.",
  owners: [
    "packages/protocol/src/companion-api.ts",
    "packages/protocol/src/obsidian-api.ts",
    // Names a Web Worker scope under the host origin, not an HTTP route.
    "packages/zotero-reads/src/client/web-worker.ts",
    // A debug server that listens for the Companion's notify event.
    "apps/zotero/scripts/debug/capture-server.ts",
  ],
  stringPrefixes: ["/zotlit/"],
});

export const localServerHttp = owned({
  description:
    "Report node:http createServer and request handling, or a hand-written HttpRouter route, outside the Local Server adapter.",
  message:
    "Serve the Local Server routes through makeObsidianApi in packages/plugin-services/src/desktop/local-server/obsidian-api.ts: keep node:http createServer and request handling in packages/plugin-services/src/desktop/local-server/listen.ts and node-http-server.ts.",
  owners: ["packages/plugin-services/src/desktop/local-server/"],
  folders: [
    "apps/obsidian/src/",
    "apps/zotero/src/",
    "packages/plugin-services/src/",
    "packages/plugin-shell/src/",
    "packages/obsidian-desktop/src/",
    "packages/obsidian-kit/src/",
    "packages/obsidian-mobile/src/",
  ],
  names: [
    "createServer",
    "RequestListener",
    "IncomingMessage",
    "ServerResponse",
  ],
  chains: ["HttpRouter.route", "HttpRouter.toHttpEffect"],
});

export const zoteroWrites = owned({
  description:
    "Report a raw write to Zotero (`authorizedSend`, or the `localWrite` and `webWrite` clients of @zotlit/zotero-api) outside the two targets of zotero-writes.",
  message:
    "Write to Zotero through packages/plugin-services/src/obsidian/zotero-writes/ (connectLocal, connectOnline): the local API and the Web API share one path and one contract suite (send-target.test.ts and paired-send-target.e2e.ts).",
  owners: [
    "packages/plugin-services/src/obsidian/zotero-writes/local.ts",
    "packages/plugin-services/src/obsidian/zotero-writes/online.ts",
    "packages/zotero-api/src/",
    // These two hold the local write client. `writeLastRead` sends through it, outside the targets: today ZotLit writes the time of a read only to the local Zotero, though zotero.org takes it too.
    "packages/plugin-services/src/obsidian/zotero-local-api/session.ts",
    "packages/plugin-services/src/obsidian/zotero-local-api/service.ts",
    "packages/e2e/src/",
  ],
  names: ["authorizedSend", "localWrite", "webWrite"],
});

export const wasiShim = owned({
  description:
    "Report an import of @bjorn3/browser_wasi_shim outside the export worker of the ZotLit Pandoc Pack.",
  message:
    "Only the export worker of the ZotLit Pandoc Pack (apps/pandoc-pack/src/worker/) uses the WASI shim, so that main.js holds no WASI. Send the conversion to that worker with startPandocWorker (packages/citations/src/core/pandoc/worker-host.ts). For another WebAssembly module, build it with no WASI import, as the citation module (@zotlit/citeproc) is.",
  owners: ["apps/pandoc-pack/src/worker/"],
  stringPrefixes: ["@bjorn3/browser_wasi_shim"],
});

export default {
  meta: { name: "zotlit-owners" },
  rules: {
    "file-menu": fileMenu,
    "library-log-sink": libraryLogSink,
    "cloud-contract-client": cloudContractClient,
    "zotero-profile": zoteroProfile,
    "vault-file-bytes": vaultFileBytes,
    "capacitor-bridge": capacitorBridge,
    "wasi-shim": wasiShim,
    "zotero-server-endpoints": zoteroServerEndpoints,
    "companion-route-path": companionRoutePath,
    "local-server-http": localServerHttp,
    "zotero-writes": zoteroWrites,
  },
};

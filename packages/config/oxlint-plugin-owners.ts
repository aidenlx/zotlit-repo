import { sep } from "node:path";

import type { AstNode, Rule } from "./oxlint-ast.ts";

interface Owned {
  readonly description: string;
  /** Paths, from the repository root, of the files and of the folders (with a trailing `/`) that own the API. */
  readonly owners: readonly string[];
  readonly message: string;
  /** Names that reach the owned API, in any position but their own declaration, and as a string (a computed member). */
  readonly names: readonly string[];
  /** Strings that name the owned API, as a literal or a template with no expression. */
  readonly strings?: readonly string[];
}

const declares = (node: AstNode) =>
  node.parent?.type === "VariableDeclarator" &&
  (node.parent as AstNode & { id?: AstNode }).id === node;

/** A rule that reports every use of an API outside the files that own it. */
function owned({
  description,
  owners,
  message,
  names,
  strings = [],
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
        Literal(node) {
          if (typeof node.value === "string" && values.has(node.value))
            report(node);
        },
        TemplateLiteral(node) {
          const [quasi] = node.quasis;
          if (
            node.expressions.length === 0 &&
            quasi?.value.cooked != null &&
            values.has(quasi.value.cooked)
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
    "Call an endpoint of ZotlitApi (the account, files and WebDAV credentials groups of ZotLit Cloud) in packages/account/src/core/api.ts: its client adds the access token and reads each refusal of ZotLit Cloud. The OAuth endpoints (OAuthApi) have their own client in core/oauth.ts.",
  owners: [
    "packages/cloud-contract/",
    "packages/cloud-testing/",
    "packages/account/src/core/api.ts",
  ],
  names: ["ZotlitApi", "AccountGroup", "FilesGroup", "WebdavCredentialsGroup"],
});

export default {
  meta: { name: "zotlit-owners" },
  rules: {
    "file-menu": fileMenu,
    "library-log-sink": libraryLogSink,
    "cloud-contract-client": cloudContractClient,
  },
};

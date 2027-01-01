import { Context, Effect, Exit, Layer, Scope } from "effect";
import { layerNoExcerpts } from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import type { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type { ManagedRuntime } from "effect";
import type { App } from "obsidian";

import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import type {
  FileManager} from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import {
  layerFileManagerFrom,
} from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

import type { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";

import { bindTemplateData } from "@zotlit/notes/desktop/template/data-handle.ts";
import type { TemplateDataLoader } from "@zotlit/notes/obsidian/template/data.ts";
import type { WorkbenchServices } from "#desktop/cli/register.ts";
import { serviceStubs } from "@zotlit/notes/__fixtures__/service-stubs.ts";

export type FixtureServices =
  | Profile
  | Template
  | NoteIndex
  | PluginSettings
  | Vault
  | MetadataCache
  | Workspace
  | FileManager;

export const workbenchContext: (
  ...overrides: readonly Context.Context<never>[]
) => Context.Context<WorkbenchServices> = serviceStubs;

export function fixtureServices(
  runtime: ManagedRuntime.ManagedRuntime<FixtureServices, never>,
): Context.Context<FixtureServices> {
  return runtime.runSync(Effect.context<FixtureServices>());
}

function withSourceIdentity(
  reads: ZoteroReads["Service"] | undefined,
  source: () => SourceIdentity,
): ZoteroReads["Service"] {
  const SourceIdentity = (() =>
    Effect.sync(source)) as ZoteroReads["Service"]["reads"]["SourceIdentity"];
  return reads === undefined
    ? stubService<ZoteroReads["Service"]>("ZoteroReads", {
        reads: stubService<ZoteroReads["Service"]["reads"]>(
          "ZoteroReadsApi",
          { SourceIdentity },
        ),
      })
    : { ...reads, reads: { ...reads.reads, SourceIdentity } };
}

export function workbenchIdentity(identity: {
  vaultName?: string;
  basePath?: string;
  apiVersion?: string;
  sourceId: string | null;
  databasePath: string;
  source?: SourceIdentity | (() => SourceIdentity);
  reads?: ZoteroReads["Service"];
  dataDir?: string;
  baseAttachmentPath?: string | null;
}): Context.Context<ObsidianEnv | VaultDisk | ZoteroPref | ZoteroReads> {
  const { vaultName, basePath, apiVersion, source, reads, ...pref } = identity;
  const answer =
    typeof source === "function"
      ? source
      : (): SourceIdentity =>
          source ?? {
            kind: "file",
            id: pref.sourceId,
            databasePath: pref.databasePath,
          };
  return Context.make(
    ObsidianEnv,
    stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
      ...(vaultName === undefined ? {} : { vaultName }),
      ...(apiVersion === undefined ? {} : { apiVersion }),
    }),
  ).pipe(
    Context.add(
      VaultDisk,
      stubService<VaultDisk["Service"]>(
        "VaultDisk",
        basePath === undefined ? {} : { basePath },
      ),
    ),
    Context.add(
      ZoteroPref,
      stubService<ZoteroPref["Service"]>("ZoteroPref", {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", pref),
        ),
      }),
    ),
    Context.add(
      ZoteroReads,
      withSourceIdentity(reads, answer),
    ),
  );
}

export function templateDataHandle(
  stack: AsyncDisposableStack,
  services: {
    readonly app: Pick<App, "vault" | "fileManager">;
    readonly zoteroReads: ZoteroReads["Service"];
    readonly template: Template["Service"];
    readonly settings: PluginSettings["Service"];
    readonly noteIndex: Pick<
      NoteIndex["Service"],
      "whenIndexed" | "getNotesByItemKey" | "getImportedNoteByNoteKey"
    >;
    readonly zoteroPref: Pick<
      ZoteroPrefSnapshot,
      "dataDir" | "baseAttachmentPath"
    >;
    readonly libraryScope?: LibraryScope["Service"];
    readonly excerpts?: Layer.Layer<ExcerptPreparation>;
  },
): TemplateDataLoader {
  const scope = Scope.makeUnsafe();
  stack.defer(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const vault = layerVaultFrom(services.app.vault);
  const capabilities = Effect.runSync(
    Layer.buildWithScope(
      Layer.mergeAll(
        vault,
        layerFileManagerFrom(services.app.fileManager).pipe(
          Layer.provide(vault),
        ),
        services.excerpts ?? layerNoExcerpts,
      ),
      scope,
    ),
  );
  return bindTemplateData(
    { runPromise: Effect.runPromise },
    Context.mergeAll(
      capabilities,
      Context.make(ZoteroReads, services.zoteroReads),
      Context.make(Template, services.template),
      Context.make(PluginSettings, services.settings),
      Context.make(
        NoteIndex,
        stubService<NoteIndex["Service"]>("NoteIndex", services.noteIndex),
      ),
      Context.make(
        ZoteroPref,
        stubService<ZoteroPref["Service"]>("ZoteroPref", {
          current: Effect.succeed(
            stubService<ZoteroPrefSnapshot>(
              "ZoteroPrefSnapshot",
              services.zoteroPref,
            ),
          ),
          get: () => Effect.undefined,
        }),
      ),
      Context.make(
        MetadataCache,
        stubService<MetadataCache["Service"]>("MetadataCache", {}),
      ),
      Context.make(
        LibraryScope,
        services.libraryScope ??
          stubService<LibraryScope["Service"]>("LibraryScope", {}),
      ),
    ),
  );
}

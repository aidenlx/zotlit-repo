import { FileSystem, Layer } from "effect";

import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { NoteFeature } from "#obsidian/note-feature/service.ts";
import { Profile } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";
import type { ProfileDialogServices } from "#obsidian/profile/dialogs.ts";

export const unimplementedProfileDialogServices = Layer.mergeAll(
  Layer.mock(Profile)({}),
  Layer.mock(Template)({}),
  Layer.mock(NoteFeature)({}),
  Layer.mock(ExcerptPreparation)({}),
  Layer.mock(Vault)({}),
  Layer.mock(ZoteroPref)({}),
  Layer.mock(ZoteroReads)({
    reads: stubService<ZoteroReadsApi>("ZoteroReads.reads", {}),
  }),
  Layer.mock(NoteIndex)({}),
  Layer.mock(PluginSettings)({}),
  Layer.mock(FileManager)({}),
  Layer.mock(MetadataCache)({}),
  Layer.mock(LibraryScope)({}),
  Layer.mock(HostFiles)({}),
  Layer.succeed(
    FileSystem.FileSystem,
    stubService<FileSystem.FileSystem>("FileSystem", {}),
  ),
  testNotifier().layer,
) satisfies Layer.Layer<ProfileDialogServices>;

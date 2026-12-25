import { Effect, FileSystem, Layer } from "effect";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { publishExcerptPng } from "./temp-store.ts";

import {
  ANNOTATION_IMAGE_COMMAND,
  answerAnnotationImage,
} from "#obsidian/excerpt-image/cli-image.ts";
import {
  ExcerptSourceUnavailable,
  excerptRequestForKey,
} from "#obsidian/excerpt-image/request.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { readerInstalled } from "#obsidian/reader-connection/status.ts";

export const layerAnnotationImageCli: Layer.Layer<
  never,
  never,
  | PluginHost
  | ZoteroReads
  | ZoteroPref
  | ExcerptImageService
  | FileSystem.FileSystem
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* PluginHost;
    const reads = yield* ZoteroReads;
    const pref = yield* ZoteroPref;
    const excerptImage = yield* ExcerptImageService;
    const fs = yield* FileSystem.FileSystem;
    const read = (key: string) =>
      Effect.gen(function* () {
        const paths = yield* libraryFilePaths.pipe(
          Effect.provideService(ZoteroPref, pref),
        );
        const snapshot = yield* reads.snapshot.pipe(
          Effect.mapError((error) =>
            ExcerptSourceUnavailable.make({ message: error.message }),
          ),
        );
        return yield* excerptRequestForKey({
          reads: snapshot,
          key,
          paths,
        });
      }).pipe(Effect.scoped);
    host.registerCliCommand(ANNOTATION_IMAGE_COMMAND, {
      description:
        "Get a PNG file path for one image or ink Annotation as JSON",
      flags: {
        key: {
          value: "<indexed-key>",
          description: "The image or ink Annotation's Indexed Key",
          required: true,
        },
      },
      handler: (params) =>
        answerAnnotationImage(params, {
          read,
          resolve: (request) => excerptImage.resolve(request),
          publish: (fingerprint, bytes) =>
            publishExcerptPng(fingerprint, bytes).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
            ),
          exists: (path) =>
            fs.stat(path).pipe(
              Effect.map(({ type }) => type === "File"),
              Effect.orElseSucceed(() => false),
            ),
          readerInstalled: Effect.sync(() => readerInstalled(host.app)),
        }),
    });
  }),
);

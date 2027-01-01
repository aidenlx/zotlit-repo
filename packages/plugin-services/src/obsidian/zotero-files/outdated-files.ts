import { Effect, Option, Schema } from "effect";

import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

const STORAGE_KEY = "zotlit-outdated-zotero-files";
const MAX_FILES = 1000;

/** A list and not an object: an object puts a key such as "23456789" first. */
const Entries = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));
const decode = Schema.decodeUnknownOption(Entries);

const load = DeviceStorage.use((storage) => storage.load(STORAGE_KEY)).pipe(
  Effect.map((stored) => new Map(Option.getOrElse(decode(stored), () => []))),
);

/**
 * The md5 of an old version that ZotLit refused. Zotero keeps no answer of the
 * server, which told so, after it uploads the attachment without a change.
 */
export const outdatedFileMd5 = (attachmentKey: string) =>
  load.pipe(
    Effect.map((all) => all.get(attachmentKey)),
    Effect.catch((error) =>
      Effect.logWarning("The list of outdated Zotero files is unreadable").pipe(
        Effect.annotateLogs({ error: error.message }),
        Effect.as(undefined),
      ),
    ),
  );

export const keepOutdatedFileMd5 = Effect.fnUntraced(
  function* (attachmentKey: string, md5: string | undefined) {
    const files = yield* load;
    files.delete(attachmentKey);
    if (md5 !== undefined) files.set(attachmentKey, md5);
    const storage = yield* DeviceStorage;
    yield* storage.save(
      STORAGE_KEY,
      files.size > 0 ? [...files].slice(-MAX_FILES) : null,
    );
  },
  Effect.catch((error) =>
    Effect.logWarning("Could not keep an outdated Zotero file").pipe(
      Effect.annotateLogs({ error: error.message }),
    ),
  ),
);

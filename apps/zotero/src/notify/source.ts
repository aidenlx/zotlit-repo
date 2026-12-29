import { Effect } from "effect";

import { sourceIdFromUris } from "@zotlit/protocol";

import { ZoteroEnv } from "#kit/env.ts";
import { ZoteroFiles } from "#kit/files.ts";

export const sourceReader = Effect.gen(function* () {
  const env = yield* ZoteroEnv;
  const files = yield* ZoteroFiles;
  return () => {
    const { profileDir, dataDir } = env;
    return {
      profileDir,
      dataDir,
      sourceId: sourceIdFromUris(files.uri(profileDir), files.uri(dataDir)),
    };
  };
});

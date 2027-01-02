import { HttpApi } from "effect/http-api";

import { BetterBibtex } from "./better-bibtex.ts";
import { LocalRead } from "./local-read.ts";
import { LocalWrite } from "./local-write.ts";
import { WebApi } from "./web-api.ts";
import { WebWrite } from "./web-write.ts";

export { BETTER_CSL_JSON, BetterBibtex } from "./better-bibtex.ts";
export { makeClient } from "./client.ts";
export { supportedVersions } from "./compat.ts";
export { WEB_API_ORIGIN, localOrigin } from "./origin.ts";
export { LocalRead } from "./local-read.ts";
export {
  AnnotationDraft,
  ItemChange,
  ItemPatch,
  LocalWrite,
  PaperDraft,
  WriteResult,
} from "./local-write.ts";
export {
  Collection,
  Count,
  CslItem,
  Group,
  GroupRoles,
  isSingleFieldCreator,
  Item,
  KeyDescription,
  Md5,
  storedFileFacts,
  VersionMap,
} from "./object.ts";
export type {
  CollectionData,
  Creator,
  ItemData,
  Library,
  Tag,
} from "./object.ts";
export { Source } from "./source.ts";
export {
  connectStream,
  InvalidStreamEvent,
  STREAM_ORIGIN,
  STREAM_RETRY_MS,
  StreamCloseReasons,
  StreamClosed,
  StreamCommand,
  StreamEvent,
  StreamMessages,
  topicLibrary,
} from "./stream.ts";
export type { StreamCloseReason, StreamConnection } from "./stream.ts";
export { DeletionList, SettingList, WebApi } from "./web-api.ts";
export { AnnotationCreate, WebWrite } from "./web-write.ts";

export const ZoteroWebApi = /* @__PURE__ */ HttpApi.make("ZoteroWebApi").add(
  WebApi,
  WebWrite,
);

export const ZoteroLocalApi = /* @__PURE__ */ HttpApi.make(
  "ZoteroLocalApi",
).add(LocalRead, LocalWrite, BetterBibtex);

import { authCallbackAction } from "@zotlit/account/core/callback-action.ts";
import {
  batchProtocolActionId,
  exploreProtocolActionId,
  importAllNotesProtocolActionId,
  importManyProtocolActionId,
  importProtocolActionId,
  openAttachmentProtocolActionId,
  protocolActionId,
  showInLibraryProtocolActionId,
  updateAllProtocolActionId,
} from "@zotlit/protocol/actions";

export const linkActions = [
  protocolActionId("open"),
  protocolActionId("update"),
  batchProtocolActionId,
  importProtocolActionId,
  importManyProtocolActionId,
  updateAllProtocolActionId,
  importAllNotesProtocolActionId,
  exploreProtocolActionId,
  showInLibraryProtocolActionId,
  openAttachmentProtocolActionId,
  ...(__CLOUD_LINE__ === null ? [] : ([authCallbackAction] as const)),
] as const;

export const mobileLinkActions = [showInLibraryProtocolActionId] as const;

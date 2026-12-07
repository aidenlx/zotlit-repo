import {
  accountAction,
  authCallbackAction,
  signedOutAction,
} from "@zotlit/account/core/callback-action.ts";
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

const accountLinkActions =
  __CLOUD_LINE__ === null
    ? []
    : ([accountAction, authCallbackAction, signedOutAction] as const);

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
  ...accountLinkActions,
] as const;

export const mobileLinkActions = [
  showInLibraryProtocolActionId,
  ...accountLinkActions,
] as const;

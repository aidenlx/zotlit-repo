import { deleteDB } from "idb";

import type { CitekeyStore } from "./store.ts";
import { citekeyStoreName, openCitekeyStore } from "./store.ts";

export const deleteCitekeyStore = (appId: string) =>
  deleteDB(citekeyStoreName(appId));

export async function openRebuiltCitekeyStore(
  appId: string,
): Promise<CitekeyStore> {
  try {
    return await openCitekeyStore(appId);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "VersionError"))
      throw error;
    await deleteCitekeyStore(appId);
    return { ...(await openCitekeyStore(appId)), rebuilt: true };
  }
}

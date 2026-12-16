import type { ZoteroRdp } from "#paired-zotero.ts";

import { obRun } from "#obsidian-cli.ts";
import { resetAuthorizations, restorePrompt } from "#paired-zotero.ts";

export async function clearSavedPermission({
  rdp,
  vaultId,
  serverID,
}: {
  rdp: ZoteroRdp;
  vaultId: string;
  serverID: string;
}): Promise<void> {
  await restorePrompt(rdp);
  await resetAuthorizations(rdp);
  await obRun(
    vaultId,
    async ({ app }, { serverID }: { serverID: string }): Promise<void> => {
      app.secretStorage.setSecret(
        "zotlit-zotero-write-authorization",
        JSON.stringify({ version: 1, serverID }),
      );
    },
    { serverID },
  );
}

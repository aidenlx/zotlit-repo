import { homedir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";

import { installLinkRecorder } from "./link-recorder.ts";
import type { ZoteroRdp } from "./paired-zotero.ts";

export const companionLabel = (
  rdp: ZoteroRdp,
  message: `zotlit-${string}`,
): Promise<string> =>
  rdp.json<string>(`(async () => {
    const { l10n } = Zotero.getMainWindow().document;
    for (let i = 0; i < 50; i++) {
      const [text] = await l10n.formatMessages([${JSON.stringify(message)}]);
      const label = text?.value ??
        text?.attributes?.find(({ name }) => name === "label")?.value;
      if (label) return label;
      await Zotero.Promise.delay(100);
    }
    throw new Error(${JSON.stringify(`The Companion has no text ${message}`)});
  })()`);

export async function recordZoteroLinks(
  rdp: ZoteroRdp,
  schemes: readonly string[],
  forwardCommand?: readonly string[],
) {
  const handler = await installLinkRecorder({
    dataHome: join(homedir(), ".local", "share"),
    configHome: process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
    schemes,
    ...(forwardCommand && { forwardCommand }),
  });
  await expect
    .poll(() =>
      rdp.json<boolean[]>(`${JSON.stringify(schemes)}.map((scheme) =>
        Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          .getService(Ci.nsIExternalProtocolService)
          .externalProtocolHandlerExists(scheme))`),
    )
    .toEqual(schemes.map(() => true));
  return handler;
}

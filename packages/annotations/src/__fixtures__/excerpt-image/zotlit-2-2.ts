import { createHash } from "node:crypto";

const SERVER_ID = "SERVER000001";

export const SEED_SERVER_ID = `insert into settings (setting, key, value) values ('localAPI', 'serverID', '${SERVER_ID}');`;

export function imageNameOfZotLit22(image: {
  dataDir: string;
  attachmentKey: string;
  annotationKey: string;
}): string {
  const identity = createHash("sha256")
    .update(
      JSON.stringify([
        image.dataDir,
        ["zotero", SERVER_ID],
        1,
        image.attachmentKey,
        image.annotationKey,
      ]),
    )
    .digest("hex");
  return `zotlit-excerpt-${identity}-${"a".repeat(64)}.png`;
}

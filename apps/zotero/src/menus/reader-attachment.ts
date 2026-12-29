import type { Library } from "#kit/library.ts";
import type { ReaderInstance } from "#kit/reader.ts";

import { getLogger } from "#kit/log.ts";

const logger = getLogger(["zotlit", "zotero", "menus", "reader"]);

export function readerAttachment(
  library: Library["Service"],
  reader: ReaderInstance,
): Zotero.Item | undefined {
  if (reader.itemID === undefined) {
    logger.debug("reader has no itemID");
    return undefined;
  }
  return library.item(reader.itemID);
}

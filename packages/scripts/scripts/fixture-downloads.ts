import { pinnedFile } from "@zotlit/config/pinned-file";

import { FIXTURE_DOWNLOADS } from "#fixture";

await Promise.all(FIXTURE_DOWNLOADS.map((file) => pinnedFile(file)));

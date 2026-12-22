import { regenerateFixtureSampleItems } from "#fixture/sample-items";
import { getWorkspaceRoot } from "#package-roots";

await regenerateFixtureSampleItems(await getWorkspaceRoot(import.meta.dirname));

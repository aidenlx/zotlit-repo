import { Effect } from "effect";

import { passMemoryGateOrExit } from "@zotlit/config/memory-gate";

await Effect.runPromise(passMemoryGateOrExit());
console.log("admitted");
setInterval(() => {}, 1000);

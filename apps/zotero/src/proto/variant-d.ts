// PROTOTYPE. The attach of this variant: the target design, static.
import { Effect } from "effect";

import { attachDesign } from "./design/index.tsx";

export const prepare = (_rootURI: string) => Effect.void;
export const attach = attachDesign;

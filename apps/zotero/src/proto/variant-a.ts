// PROTOTYPE. The attach of this variant. The build aliases #proto/variant.ts to it.
import { Effect } from "effect";

import { attachA } from "./a.tsx";

export const prepare = (_rootURI: string) => Effect.void;
export const attach = attachA;

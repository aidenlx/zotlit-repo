import type { DateTime } from "effect";

export type SendCondition =
  | { readonly kind: "ready" }
  | { readonly kind: "offline" }
  | { readonly kind: "paused"; readonly until: DateTime.Utc };

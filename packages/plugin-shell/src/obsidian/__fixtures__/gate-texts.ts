import type { PackGateState } from "#obsidian/pack-gate-state.ts";

import { gatePrompt } from "#obsidian/pack-gate-state.ts";

type Shown = Exclude<PackGateState, { state: "ready" }>;

const PINNED = "2.3.0";

const SHOWN: readonly Shown[] = [
  { state: "absent", pinned: PINNED },
  { state: "mismatch", installed: "2.2.0", pinned: PINNED },
  { state: "mismatch", installed: "2.4.0", pinned: PINNED },
  { state: "update-needed", of: "zotlit", installed: "2.2.0" },
  { state: "update-needed", of: "this-plugin", installed: "2.4.0" },
  { state: "damaged", installed: PINNED },
  { state: "installing" },
  { state: "install-failed", cause: { state: "absent", pinned: PINNED } },
];

/** Each text that the gate can show before the pack gives a language. */
export const gateTexts = (): readonly string[] =>
  SHOWN.flatMap((now) => {
    const { text, action } = gatePrompt(
      now,
      { id: "zotlit", name: "ZotLit" },
      { bytes: 6_400_000 },
    );
    return action ? [text, action.label] : [text];
  });

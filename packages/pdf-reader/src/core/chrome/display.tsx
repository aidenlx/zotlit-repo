/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { DisplayPanel } from "./display-panel.tsx";
import { IconButton } from "./native/icon-button.tsx";
import { besideRail, overBar } from "./panel-place.ts";
import { openPanel } from "./panel.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isOffered } from "#/core/shell/machine.ts";
import { isSmall } from "#/core/shell/state.ts";

export function Display(): JSX.Element {
  const model = useChrome();
  const { host, actions, shell } = model;
  const state = useAtomValue(shell);
  const button = useRef<HTMLButtonElement>(null);
  const open = state.panel === "display" && state.front;
  const inBar = isSmall(state);
  const label = host.t("pdf_reader_display");
  useLayoutEffect(() => {
    if (!open) return;
    let panel: Disposable | null = null;
    let live = true;
    void import("./ui/segmented.tsx").then(({ Segmented }) => {
      if (!live) return;
      panel = openPanel(model, {
        owner: button.current!,
        part: "display-panel",
        label,
        place: inBar ? overBar : besideRail,
        content: <DisplayPanel Segmented={Segmented} />,
      });
    });
    return () => {
      live = false;
      panel?.[Symbol.dispose]();
    };
  }, [open, model, label, inBar]);
  return (
    <IconButton
      icon="lucide-sliders-horizontal"
      part="display"
      label={label}
      popup="dialog"
      expanded={open}
      disabled={!isOffered(state)}
      buttonRef={button}
      onClick={() => actions.send({ type: "open-display" })}
    />
  );
}

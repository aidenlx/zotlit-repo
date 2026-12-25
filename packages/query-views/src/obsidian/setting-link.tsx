import type { ComponentProps } from "react";

import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { FOCUS, PLAIN } from "./citing-papers/row.tsx";
import { PHONE_TAP } from "./phone-tap.ts";

/* oxlint-disable zotlit-css/native-control-layout -- the settings link at the end of a line takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const LINE_ACTION = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    PHONE_TAP(),
    "zt:relative zt:inline-block zt:cursor-(--cursor) zt:rounded-(--radius-s) zt:whitespace-nowrap zt:text-accent-text zt:underline zt:underline-offset-2",
  ),
);
/* oxlint-enable zotlit-css/native-control-layout */

export function LineAction(
  props: Omit<ComponentProps<"button">, "type" | "className">,
) {
  return (
    <>
      {" "}
      <button type="button" className={LINE_ACTION()} {...props} />
    </>
  );
}

export function SettingLink({
  row,
  openSetting,
}: {
  row: string;
  openSetting: (row: string) => void;
}) {
  return (
    <LineAction data-setting-link={row} onClick={() => openSetting(row)}>
      {m.search_view_index_open_settings()}
    </LineAction>
  );
}

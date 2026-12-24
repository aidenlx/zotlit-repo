import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { FOCUS, PLAIN } from "./citing-papers/row.tsx";
import { PHONE_TAP } from "./phone-tap.ts";

/* oxlint-disable zotlit-css/native-control-layout -- the settings link at the end of a line takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const SETTING_LINK = cn(
  PLAIN,
  FOCUS,
  PHONE_TAP,
  "zt:relative zt:inline-block zt:cursor-(--cursor) zt:rounded-(--radius-s) zt:whitespace-nowrap zt:text-accent-text zt:underline zt:underline-offset-2",
);
/* oxlint-enable zotlit-css/native-control-layout */

/** Stands after the text of a line and opens the settings at the row that the text tells about. */
export function SettingLink({
  row,
  openSetting,
}: {
  row: string;
  openSetting: (row: string) => void;
}) {
  return (
    <>
      {" "}
      <button
        type="button"
        className={SETTING_LINK}
        data-setting-link={row}
        onClick={() => openSetting(row)}
      >
        {m.search_view_index_open_settings()}
      </button>
    </>
  );
}

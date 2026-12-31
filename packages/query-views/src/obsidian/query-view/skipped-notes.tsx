import { useState } from "react";

import { Disclosure } from "@zotlit/obsidian-kit/components/disclosure.tsx";
import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { skippedOf, useQueryTask, useQueryViewState } from "./model.ts";
import { useVaultVersion } from "./vault-cell.tsx";
import type { QueryView } from "./view.tsx";

export function SkippedNotes({ view }: { view: QueryView }) {
  const skipped = useQueryViewState(view, skippedOf);
  if (skipped.length === 0) return null;
  return (
    <Notice
      tone="warning"
      announce="none"
      className="zt:mx-3 zt:mt-2 zt:mb-0"
      data-query-skipped-notes={skipped.length}
    >
      <SkippedList view={view} skipped={skipped} />
    </Notice>
  );
}

function SkippedList({
  view,
  skipped,
}: {
  view: QueryView;
  skipped: ReturnType<typeof skippedOf>;
}) {
  const [open, setOpen] = useState(false);
  const { literatureNotes: notes } = view.tableDeps;
  const run = useQueryTask();
  useVaultVersion(notes);
  const links = skipped
    .flatMap(({ itemKey, ...reason }) => {
      const note = notes.find(itemKey, view.vaultHost());
      return note ? [{ itemKey, note, reason }] : [];
    })
    .toSorted((a, b) => a.note.basename.localeCompare(b.note.basename));
  return (
    <>
      {m.query_view_skipped_notes({ count: skipped.length })}{" "}
      <Disclosure variant="link" open={open} onOpenChange={setOpen}>
        {m.query_view_skipped_notes_show()}
      </Disclosure>
      {open && (
        <ul className="zt:m-0 zt:mt-1 zt:max-h-40 zt:list-none zt:overflow-y-auto zt:p-0 zt:text-(--text-muted)">
          {links.map(({ itemKey, note, reason }) => (
            <li key={itemKey}>
              <a
                className="internal-link"
                href={note.path}
                data-query-skipped-note={itemKey}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  run(notes.open(note, event.nativeEvent));
                }}
              >
                {note.basename}
              </a>{" "}
              {m.query_view_skipped_note_reason(reason)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

import type { QueryFileDataset } from "#core/query-view/query-file.ts";

import {
  Chooser,
  useChooserPageText,
} from "@zotlit/obsidian-kit/components/chooser.tsx";
import type { ChooserPageMenuItem } from "@zotlit/obsidian-kit/components/chooser.tsx";
import {
  Dropdown,
  DropdownItem,
} from "@zotlit/obsidian-kit/components/obsidian/dropdown.tsx";
import { Slider } from "@zotlit/obsidian-kit/components/obsidian/slider.tsx";
import { Toggle } from "@zotlit/obsidian-kit/components/obsidian/toggle.tsx";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

import { CardsLayoutFields, cardsLayoutOptions } from "./cards-layout.tsx";
import { DATASETS } from "./datasets.ts";
import type { AnnotationsLayoutOptions } from "./layouts.ts";
import {
  ANNOTATIONS_LAYOUT,
  annotationsLayoutOptions,
  CARD_WIDTH,
  layoutsFor,
} from "./layouts.ts";
import { ListLayoutFields, listLayoutOptions } from "./list-layout.tsx";
import { shownFile, useQueryViewState } from "./model.ts";
import type { ViewNameIssue } from "./view-edits.ts";
import { VIEW_NAME_RESERVED, viewNameIssue } from "./view-edits.ts";
import type { QueryView } from "./view.tsx";

import { QUERY_FILE_DATASETS } from "#core/query-view/query-file.ts";
import { reorderSteps } from "#obsidian/query-view/reorder.tsx";

function issueText(issue: ViewNameIssue): string {
  switch (issue) {
    case "empty":
      return m.query_view_name_empty();
    case "taken":
      return m.query_view_name_taken();
    case "invalid":
      return m.query_view_name_invalid({
        characters: VIEW_NAME_RESERVED.join(" "),
      });
    default:
      issue satisfies never;
      return "";
  }
}

export function viewActions({
  view,
  index,
  after,
}: {
  view: QueryView;
  index: number;
  after?: { duplicated?: (name: string) => void; deleted?: () => void };
}): ChooserPageMenuItem[] {
  const file = view.state.getState().file;
  if (!file || index < 0) return [];
  const { up, down } = reorderSteps(index, file.views.length);
  return [
    {
      title: m.query_view_default_view(),
      icon: "layers-2",
      checked: index === 0,
      hook: "default",
      onSelect: () => view.document.moveView(index, 0),
    },
    ...(Platform.isMobile
      ? [
          {
            title: m.query_view_move_up(),
            icon: "arrow-up",
            disabled: up === null,
            hook: "move-up",
            onSelect: () => {
              if (up !== null) view.document.moveView(index, up);
            },
          },
          {
            title: m.query_view_move_down(),
            icon: "arrow-down",
            disabled: down === null,
            hook: "move-down",
            onSelect: () => {
              if (down !== null) view.document.moveView(index, down);
            },
          },
        ]
      : []),
    {
      title: m.query_view_duplicate_view(),
      icon: "files",
      hook: "duplicate",
      onSelect: () => {
        view.document.duplicateView(index);
        const name = view.viewName;
        if (name !== null) after?.duplicated?.(name);
      },
    },
    {
      title: m.query_view_delete_view(),
      icon: "trash-2",
      warning: true,
      disabled: file.views.length <= 1,
      hook: "delete",
      onSelect: () => {
        view.document.deleteView(index);
        after?.deleted?.();
      },
    },
  ];
}

export function ConfigureViewFields({
  view,
  name,
  onRenamed,
}: {
  view: QueryView;
  name: string;
  onRenamed: (name: string) => void;
}) {
  const file = useQueryViewState(view, shownFile);
  const index = file?.views.findIndex((shown) => shown.name === name) ?? -1;
  const shown = file?.views[index];
  const [draft, setDraft, rename] = useChooserPageText(name, (typed) => {
    const now = view.state.getState().file;
    const at = now?.views.findIndex((candidate) => candidate.name === name);
    const next = typed.trim();
    if (!now || at === undefined || at < 0) return false;
    if (next === name) return true;
    if (viewNameIssue(now, at, next) !== null) return false;
    view.document.renameView(at, next);
    onRenamed(next);
    return true;
  });
  const issue = file && index >= 0 ? viewNameIssue(file, index, draft) : null;
  if (!shown) return null;
  const set = (key: string, value: unknown) =>
    view.document.setViewOption(index, key, value);
  return (
    <>
      <Chooser.PageField
        label={m.query_view_view_name()}
        description={issue && issueText(issue)}
        invalid={issue !== null}
      >
        <input
          type="text"
          value={draft}
          spellCheck={false}
          aria-invalid={issue !== null}
          data-query-view-name=""
          onInput={(event) => setDraft(event.currentTarget.value)}
          onBlur={rename}
        />
      </Chooser.PageField>
      <Chooser.PageField
        label={m.query_view_dataset()}
        description={m.query_view_dataset_desc()}
      >
        <Dropdown
          value={shown.from ?? "annotations"}
          data-query-view-dataset=""
          onChange={(dataset) =>
            view.document.setViewDataset(index, dataset as QueryFileDataset)
          }
        >
          {QUERY_FILE_DATASETS.map((dataset) => (
            <DropdownItem key={dataset} value={dataset}>
              {DATASETS[dataset].name()}
            </DropdownItem>
          ))}
        </Dropdown>
      </Chooser.PageField>
      <Chooser.PageField label={m.query_view_layout()}>
        <Dropdown
          value={shown.type}
          data-query-view-layout=""
          onChange={(type) => view.document.setViewLayout(index, type)}
        >
          {layoutsFor(shown, view.layouts).map((layout) => (
            <DropdownItem key={layout.type} value={layout.type}>
              {layout.name()}
            </DropdownItem>
          ))}
        </Dropdown>
      </Chooser.PageField>
      {shown.type === ANNOTATIONS_LAYOUT.type && (
        <AnnotationsLayoutFields
          options={annotationsLayoutOptions(shown)}
          set={set}
        />
      )}
      {shown.type === "list" && (
        <ListLayoutFields options={listLayoutOptions(shown)} set={set} />
      )}
      {shown.type === "cards" && (
        <CardsLayoutFields options={cardsLayoutOptions(shown)} set={set} />
      )}
    </>
  );
}

function AnnotationsLayoutFields({
  options,
  set,
}: {
  options: AnnotationsLayoutOptions;
  set: (key: keyof AnnotationsLayoutOptions, value: unknown) => void;
}) {
  const labelId = useUniqueId();
  return (
    <>
      <Chooser.PageField label={m.query_view_card_width()}>
        <Slider
          value={options.cardWidth}
          min={CARD_WIDTH.min}
          max={CARD_WIDTH.max}
          step={CARD_WIDTH.step}
          instant
          dynamicTooltip
          data-query-view-option="cardWidth"
          onChange={(value) => set("cardWidth", value)}
        />
      </Chooser.PageField>
      {(
        [
          ["showComment", m.query_view_show_comment()],
          ["showTags", m.query_view_show_tags()],
          ["showPage", m.query_view_show_page()],
        ] as const
      ).map(([key, label]) => (
        <Chooser.PageField
          key={key}
          label={label}
          labelId={`${labelId}-${key}`}
          inline
        >
          <span className="zt:flex" data-query-view-option={key}>
            <Toggle
              value={options[key]}
              aria-labelledby={`${labelId}-${key}`}
              onChange={(value) => set(key, value)}
            />
          </span>
        </Chooser.PageField>
      ))}
    </>
  );
}

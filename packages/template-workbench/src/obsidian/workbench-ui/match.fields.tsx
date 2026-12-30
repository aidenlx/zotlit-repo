import type {
  CustomFilterFieldKind,
  DatasetFilterFieldKind,
  FilterDataset,
  FilterField,
  FilterFieldKind,
  FilterOperator,
  FilterRow,
} from "#core/filter-fields/fields.ts";
import type { IconName } from "obsidian";
import type { ReactNode } from "react";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import { useContainerName } from "./host.tsx";
import { ChipInput } from "./match.chips.tsx";
import type {
  ConditionGroup,
  MatchConditionKind,
  MatchVocabulary,
} from "./match.draft.ts";
import { MatchInput } from "./match.input.tsx";
import { MatchSelect } from "./match.rows.tsx";

import {
  filterFields,
  isDatasetFieldKind,
  formatFilterRow,
  freshFilterRow,
  parseFilterRow,
  rowOperators,
  withHeldChoice,
  withOperator,
} from "#core/filter-fields/fields.ts";
import { annotationFields } from "#core/filter-fields/one-annotation.ts";

const matchInput = lazyClasses(() =>
  cn(
    // oxlint-disable-next-line zotlit-css/native-control-layout -- the height is Obsidian's own --input-height, so that the bare number or date input of one row is as tall as the MatchInput of a text field in another row.
    "zt:min-h-(--input-height) zt:min-w-0 zt:w-full zt:flex-auto zt:shrink-0",
  ),
);

export interface FilterValues {
  readonly tags: readonly string[];
  readonly collections: readonly string[];
  readonly libraries: readonly { id: string; name: string | null }[];
}

type Label = () => string;

type NamedFilterFieldKind = Exclude<
  FilterFieldKind,
  CustomFilterFieldKind | DatasetFilterFieldKind
>;

const KIND_LABELS: Record<NamedFilterFieldKind, Label> = {
  color: m.workbench_filter_field_color,
  tags: m.workbench_filter_field_tag,
  comment: m.workbench_filter_field_comment,
  text: m.workbench_filter_field_text,
  page: m.workbench_filter_field_page,
  "date-added": m.workbench_filter_field_date_added,
  "date-modified": m.workbench_filter_field_date_modified,
  "item-title": m.workbench_filter_field_item_title,
  creators: m.workbench_filter_field_creator,
  "first-author": m.workbench_filter_field_first_author,
  year: m.workbench_filter_field_year,
  "item-type": m.workbench_filter_field_item_type,
  collection: m.workbench_filter_field_collection,
  library: m.workbench_filter_field_library,
  "attachment-title": m.workbench_filter_field_attachment_title,
  "file-type": m.workbench_filter_field_file_type,
  author: m.workbench_filter_field_author,
  "tag-line": m.workbench_filter_field_tag_line,
  "annotation-color": m.workbench_filter_field_annotation_color,
  "match-color": m.workbench_filter_field_match_color,
  "match-color-value": m.workbench_filter_field_match_color,
  "match-tags": m.workbench_filter_field_match_tag,
};

const OPERATOR_LABELS: Record<FilterOperator, Label> = {
  contains: m.workbench_filter_op_contains,
  "does-not-contain": m.workbench_filter_op_does_not_contain,
  "contains-match-case": m.workbench_filter_op_contains_match_case,
  "does-not-contain-match-case":
    m.workbench_filter_op_does_not_contain_match_case,
  "contains-any": m.workbench_filter_op_contains_any,
  "contains-all": m.workbench_filter_op_contains_all,
  within: m.workbench_filter_op_within,
  "within-any-of": m.workbench_filter_op_within_one_of,
  "not-within": m.workbench_filter_op_not_within,
  is: m.workbench_filter_op_is,
  "is-any-of": m.workbench_filter_op_is_one_of,
  "is-not": m.workbench_filter_op_is_not,
  "not-is": m.workbench_filter_op_is_not,
  "is-empty": m.workbench_filter_op_is_empty,
  "is-not-empty": m.workbench_filter_op_is_not_empty,
  before: m.workbench_filter_op_before,
  after: m.workbench_filter_op_after,
  "on-or-before": m.workbench_filter_op_on_or_before,
  "on-or-after": m.workbench_filter_op_on_or_after,
  "is-true": m.workbench_filter_op_is_true,
  "is-false": m.workbench_filter_op_is_false,
  between: m.workbench_filter_op_between,
  "not-between": m.workbench_filter_op_not_between,
  "not-on-or-after": m.workbench_filter_op_not_on_or_after,
  "not-on-or-before": m.workbench_filter_op_not_on_or_before,
  "does-not-contain-any": m.workbench_filter_op_does_not_contain_any,
};

const TYPE_LABELS: Partial<
  Record<FilterField["type"], Partial<Record<FilterOperator, Label>>>
> = {
  collection: {
    contains: m.workbench_filter_op_in,
    "does-not-contain": m.workbench_filter_op_not_in,
    "contains-any": m.workbench_filter_op_in_one_of,
    "contains-all": m.workbench_filter_op_in_all_of,
    "is-empty": m.workbench_filter_op_is_empty,
    "is-not-empty": m.workbench_filter_op_is_not_empty,
  },
  name: {
    contains: m.workbench_filter_op_has_name,
    "does-not-contain": m.workbench_filter_op_does_not_have_name,
    "contains-any": m.workbench_filter_op_has_any_name,
  },
  "short-form": {
    contains: m.workbench_filter_op_has,
    "does-not-contain": m.workbench_filter_op_does_not_have,
    "contains-any": m.workbench_filter_op_has_any,
    "does-not-contain-any": m.workbench_filter_op_has_none,
  },
};

const KIND_LABELS_OF_OPERATORS: Partial<
  Record<FilterFieldKind, Partial<Record<FilterOperator, Label>>>
> = {
  year: {
    "not-between": m.workbench_filter_op_year_not_between,
    "not-on-or-after": m.workbench_filter_op_year_not_on_or_after,
    "not-on-or-before": m.workbench_filter_op_year_not_on_or_before,
  },
};

export const operatorLabel = (
  field: Pick<FilterField, "kind" | "type">,
  operator: FilterOperator,
): string =>
  (
    KIND_LABELS_OF_OPERATORS[field.kind]?.[operator] ??
    TYPE_LABELS[field.type]?.[operator] ??
    OPERATOR_LABELS[operator]
  )();

const KIND_DETAILS: Partial<Record<FilterFieldKind, Label>> = {
  author: m.workbench_filter_detail_author,
  creators: m.workbench_filter_detail_creator,
};

const COLORS: readonly [string, Label][] = [
  ["yellow", m.workbench_filter_color_yellow],
  ["red", m.workbench_filter_color_red],
  ["green", m.workbench_filter_color_green],
  ["blue", m.workbench_filter_color_blue],
  ["purple", m.workbench_filter_color_purple],
  ["magenta", m.workbench_filter_color_magenta],
  ["orange", m.workbench_filter_color_orange],
  ["gray", m.workbench_filter_color_gray],
  ["plum", m.workbench_filter_color_plum],
];

const FILE_TYPES: readonly [string, Label][] = [
  ["pdf", m.workbench_filter_file_type_pdf],
  ["epub", m.workbench_filter_file_type_epub],
  ["web", m.workbench_filter_file_type_web],
  ["other", m.workbench_filter_file_type_other],
];

function choices(
  kind: FilterFieldKind,
  { values, locale }: { values: FilterValues; locale: string },
): readonly [string, string][] {
  switch (kind) {
    case "color":
    case "annotation-color":
    case "match-color":
      return COLORS.map(([value, label]) => [value, label()]);
    case "file-type":
      return FILE_TYPES.map(([value, label]) => [value, label()]);
    case "item-type": {
      const labels = locale === "zh-CN" ? "zh-CN" : "en-US";
      return ITEM_TYPES.map((type) => [type.name, type.labels[labels]]);
    }
    case "library":
      return values.libraries.map(({ id, name }) => [
        id,
        id === "personal"
          ? m.workbench_filter_library_personal()
          : (name ?? id),
      ]);
    default:
      return [];
  }
}

function RowOperator({
  field,
  condition,
  onChange,
}: {
  field: FilterField;
  condition: FilterRow;
  onChange: (next: FilterRow) => void;
}) {
  return (
    <MatchSelect
      aria-label={m.workbench_filter_operator()}
      value={condition.operator}
      onChange={(value) =>
        onChange(withOperator(condition, value as FilterOperator))
      }
      options={rowOperators(field, condition).map((operator) => ({
        value: operator,
        label: operatorLabel(field, operator),
      }))}
    />
  );
}

function RowValue({
  field,
  condition,
  values,
  onChange,
}: {
  field: FilterField;
  condition: FilterRow;
  values: FilterValues;
  onChange: (next: FilterRow) => void;
}) {
  const valueName = useContainerName(m.workbench_filter_value());
  const { operator } = condition;
  if (
    operator === "is-empty" ||
    operator === "is-not-empty" ||
    field.type === "boolean"
  )
    return null;
  const tagged = TAG_KINDS.has(field.kind);
  const colored = field.kind === "annotation-color";
  const labelled =
    field.type === "choice" || colored
      ? withHeldChoice(
          choices(field.kind, { values, locale: runtime.getLocale() }),
          condition.value,
        )
      : undefined;
  const suggestions = tagged
    ? values.tags
    : field.type === "collection"
      ? values.collections
      : undefined;
  const placeholder = tagged
    ? m.workbench_filter_tag_placeholder()
    : field.type === "collection"
      ? m.workbench_filter_collection_placeholder()
      : m.workbench_filter_value();
  if (
    operator === "contains-any" ||
    operator === "does-not-contain-any" ||
    operator === "contains-all" ||
    operator === "is-any-of" ||
    operator === "within-any-of"
  )
    return (
      <ChipInput
        values={condition.values}
        onChange={(next) => onChange({ ...condition, values: next })}
        placeholder={placeholder}
        suggestions={suggestions}
        choices={labelled}
        inputMode={field.type === "number" ? "numeric" : undefined}
      />
    );
  if (labelled)
    return (
      <MatchSelect
        searchable={field.kind === "item-type" || field.kind === "library"}
        data-part="control"
        className="zt:min-w-0 zt:max-w-full zt:[div&]:flex zt:[div&]:flex-col"
        aria-label={m.workbench_filter_value()}
        value={condition.value}
        onChange={(value) => onChange({ ...condition, value })}
        placeholder={m.workbench_match_value_empty()}
        options={labelled.map(([value, label]) => ({ value, label }))}
      />
    );
  if (operator === "between" || operator === "not-between") {
    const [from = "", to = ""] = condition.values;
    const bound = (value: string, at: 0 | 1) => (
      <input
        data-part="input"
        className={matchInput()}
        type="number"
        aria-label={
          at === 0 ? m.workbench_filter_from() : m.workbench_filter_to()
        }
        placeholder={
          at === 0 ? m.workbench_filter_from() : m.workbench_filter_to()
        }
        value={value}
        onInput={(event) =>
          onChange({
            ...condition,
            values:
              at === 0
                ? [event.currentTarget.value, to]
                : [from, event.currentTarget.value],
          })
        }
      />
    );
    return (
      <>
        {bound(from, 0)}
        {bound(to, 1)}
      </>
    );
  }
  if (field.type === "number" || field.type === "date")
    return (
      <>
        <input
          data-part="input"
          className={matchInput()}
          type={field.type}
          {...valueName.attrs}
          placeholder={m.workbench_match_value_empty()}
          value={condition.value}
          onInput={(event) =>
            onChange({ ...condition, value: event.currentTarget.value })
          }
        />
        {valueName.hiddenName}
      </>
    );
  return (
    <>
      <MatchInput
        data-part="input"
        className={matchInput()}
        {...valueName.attrs}
        placeholder={placeholder}
        suggestions={suggestions}
        value={condition.value}
        onChange={(value) => onChange({ ...condition, value })}
      />
      {valueName.hiddenName}
    </>
  );
}

const FIELD_ICONS: Record<FilterField["type"], IconName> = {
  text: "text",
  list: "list",
  collection: "list",
  choice: "text",
  number: "binary",
  date: "calendar",
  boolean: "check-square",
  name: "user",
  "short-form": "tags",
};

const TAG_KINDS: ReadonlySet<FilterFieldKind> = new Set([
  "tags",
  "tag-line",
  "match-tags",
]);

function FieldIcon({ field }: { field: FilterField }) {
  return (
    <Icon
      name={
        TAG_KINDS.has(field.kind)
          ? "tags"
          : field.kind === "annotation-color"
            ? "highlighter"
            : FIELD_ICONS[field.type]
      }
    />
  );
}

function kindLabel({ kind, tagLists }: FilterField): string {
  if (tagLists) return m.workbench_filter_field_annotation_tag_line();
  if (isDatasetFieldKind(kind)) return kind.slice("field:".length);
  return kind.startsWith("custom:")
    ? kind.slice("custom:".length)
    : KIND_LABELS[kind as NamedFilterFieldKind]();
}

export type FilterDraft = ConditionGroup<FilterRow>;

export function filterVocabulary(
  dataset: FilterDataset,
  {
    values,
    issue,
    fault,
    label,
    icon,
    extra = [],
    search = false,
    annotationGroups = false,
  }: {
    values: FilterValues;
    issue?: MatchVocabulary<FilterRow>["issue"];
    fault?: MatchVocabulary<FilterRow>["fault"];
    label?: (field: FilterField) => string | null | undefined;
    icon?: (field: FilterField) => ReactNode;
    extra?: readonly FilterField[];
    search?: boolean;
    annotationGroups?: boolean;
  },
): MatchVocabulary<FilterRow> {
  const options = { values, label, icon };
  const inside = annotationGroups ? annotationFields(dataset) : [];
  return {
    ...conditionsOf([...filterFields(dataset, { search }), ...extra], options),
    ...(issue ? { issue } : {}),
    ...(fault ? { fault } : {}),
    ...(inside.length > 0 && { annotation: conditionsOf(inside, options) }),
  };
}

function conditionsOf(
  fields: readonly FilterField[],
  {
    values,
    label,
    icon,
  }: {
    values: FilterValues;
    label?: (field: FilterField) => string | null | undefined;
    icon?: (field: FilterField) => ReactNode;
  },
): Pick<MatchVocabulary<FilterRow>, "kinds" | "newKind"> {
  let last: { text: string; row: FilterRow | null } | undefined;
  const parsed = (text: string) => {
    if (last?.text !== text) last = { text, row: parseFilterRow(text, fields) };
    return last.row;
  };
  const kinds = fields.map((field): MatchConditionKind<FilterRow> => ({
    kind: field.kind,
    label: label?.(field) ?? field.label ?? kindLabel(field),
    icon: icon ? icon(field) : <FieldIcon field={field} />,
    detail: KIND_DETAILS[field.kind]?.() ?? field.path,
    ...(field.searchTerms && { searchTerms: field.searchTerms }),
    ...(field.offered === false && { offered: false }),
    fresh: () => freshFilterRow(field),
    parse: (text) => {
      const row = parsed(text);
      return row?.kind === field.kind ? row : null;
    },
    format: (row) => formatFilterRow(row, fields),
    renderOperator: ({ condition, onChange }) => (
      <RowOperator field={field} condition={condition} onChange={onChange} />
    ),
    renderValue: ({ condition, onChange }) => (
      <RowValue
        field={field}
        condition={condition}
        values={values}
        onChange={onChange}
      />
    ),
  }));
  return { kinds, newKind: fields[0]!.kind };
}

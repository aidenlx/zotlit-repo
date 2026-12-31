import type { WorkbenchDocumentController } from "#core/document/controller.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useLayoutEffect, useMemo, useState, useRef } from "react";

import { composeFilterTree } from "@zotlit/filter-expression";
import type { FilterPath } from "@zotlit/filter-expression";
import { ITEMS } from "@zotlit/item-query";
import { iconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import type { MatchTree } from "@zotlit/templates/facade";
import { FIELD_LABELS } from "@zotlit/zotero-types/field-labels";

import { useCustomFieldNames } from "./custom-fields.ts";
import { useWorkbenchModel } from "./editor.tsx";
import { ExampleActions } from "./example-state.tsx";
import { schemaLocale } from "./explorer-sections.ts";
import type { WorkbenchMatchResult } from "./host.tsx";
import {
  matchRowGroup,
  matchRowHandle,
  templateWorkbenchButton,
  workbenchRow,
} from "./look.ts";
import type {
  ConditionGroup,
  ConditionPath,
  EditorCondition,
  LabelledRow,
  MatchFilter,
  MatchVocabulary,
  RowCondition,
} from "./match.draft.ts";
import {
  appendAt,
  asExpression,
  asVisual,
  canMove,
  freshGroup,
  freshRow,
  offeredKinds,
  fitsVocabulary,
  fromFilter,
  groupVocabulary,
  isExpression,
  isGroup,
  moveAt,
  placeholderRow,
  removeAt,
  replaceAt,
  placeKey,
  settle,
  storedFilter,
  storesFilter,
  updateGroup,
} from "./match.draft.ts";
import { MatchExpressionInput } from "./match.expression.tsx";
import type { FilterValues } from "./match.fields.tsx";
import { filterVocabulary } from "./match.fields.tsx";
import type { MatchLook } from "./match.look.ts";
import {
  matchPredicate,
  MatchLookContext,
  useMatchLook,
} from "./match.look.ts";
import { MatchSelect } from "./match.rows.tsx";
import type { Reorder } from "./reorder.ts";
import { useReorder } from "./reorder.ts";
import { TabDocsLink } from "./tab-bar.tsx";

import { isDatasetFieldKind } from "#core/filter-fields/fields.ts";
import { datasetVocabulary } from "#core/language/expression-vocabulary.ts";

const matchPane = lazyClasses(() =>
  cn(
    "zt:flex zt:min-w-0 zt:flex-col zt:gap-4 zt:text-sm",
    "zt:[--icon-size:var(--icon-s)] zt:[--icon-stroke:var(--icon-s-stroke-width)]",
    "zt:[&>p]:text-xs zt:[&>p]:leading-normal zt:[&>p]:text-pretty zt:[&>p]:text-muted-foreground",
  ),
);
const matchActions = lazyClasses(() =>
  cn("zt:flex zt:flex-wrap zt:items-center zt:gap-2"),
);
const matchGroup = lazyClasses(() =>
  cn(
    "zt:flex zt:w-full zt:min-w-0 zt:flex-1 zt:flex-col zt:gap-2 zt:data-[state=nested]:rounded-md zt:data-[state=nested]:border zt:data-[state=nested]:border-border zt:data-[state=nested]:bg-card zt:data-[state=nested]:p-2 zt:[&>[data-part=actions]:first-child]:justify-between",
    matchRowGroup(),
  ),
);
const matchIconButton = lazyClasses(() =>
  cn(
    iconButton(),
    "zt:shrink-0 zt:aria-disabled:cursor-default zt:aria-disabled:opacity-50",
  ),
);
const matchRow = lazyClasses(() => workbenchRow());
const matchHandle = lazyClasses(() => matchRowHandle());
const matchConjunction = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-(--input-height) zt:items-center zt:justify-end zt:text-end zt:text-sm zt:text-muted-foreground zt:[overflow-wrap:anywhere]",
  ),
);
const matchButton = lazyClasses(() => templateWorkbenchButton());
const matchStatement = lazyClasses(() =>
  cn(
    "zt:flex zt:min-w-0 zt:items-start zt:overflow-hidden zt:rounded-md zt:bg-input zt:ring-1 zt:ring-border-hover zt:focus-within:ring-2 zt:focus-within:ring-border-focus",
    "zt:[--dropdown-background-hover:var(--background-modifier-form-field-hover)] zt:[--dropdown-background:var(--background-modifier-form-field)] zt:[--input-border-width-focus:0px] zt:[--input-border-width:0px] zt:[--input-radius:0px] zt:[--input-shadow:none]",
    "zt:[&_[data-part=wrapper]>select]:[field-sizing:content] zt:[&_[data-part=wrapper]>select]:w-full zt:data-invalid:ring-(--background-modifier-error)",
    "zt:[&>[data-part=actions]]:h-(--input-height) zt:[&>[data-part=actions]]:shrink-0 zt:[&>[data-part=actions]]:flex-nowrap zt:[&>[data-part=actions]]:gap-0 zt:[&>[data-part=actions]]:px-0.5",
  ),
);
const matchFields = lazyClasses(() =>
  cn(
    "zt:flex zt:min-w-0 zt:flex-1 zt:flex-wrap zt:items-stretch zt:overflow-hidden",
  ),
);
const matchValue = lazyClasses(() =>
  cn(
    "zt:-ms-px zt:-mt-px zt:flex zt:max-w-full zt:min-w-0 zt:grow zt:basis-[min-content] zt:items-start zt:border-s zt:border-t zt:border-border zt:empty:hidden",
    "zt:[&>:is([data-part=input],div[data-part=control])]:w-[12ch] zt:[&>:not([data-part=actions],datalist)]:flex-auto",
  ),
);

export type {
  LabelledRow,
  MatchFilter,
  MatchVocabulary,
} from "./match.draft.ts";

const NO_VALUES: FilterValues = { tags: [], collections: [], libraries: [] };

const NO_TEST = Atom.make(
  AsyncResult.initial<WorkbenchMatchResult | "failed", unknown>(),
);

export function MatchPane({
  controller,
  vocabularyRevision,
  exampleMessage,
  onRetry,
  onChooseItem,
}: {
  controller: WorkbenchDocumentController;
  vocabularyRevision?: string | number;
  exampleMessage?: string | null;
  onRetry?: () => void;
  onChooseItem?: () => void;
}) {
  const model = useWorkbenchModel();
  const item = useAtomValue(model.item);
  useAtomValue(model.document.revision);
  const readable = controller.document !== null;
  const match = useAtomValue(model.match);
  const [writeProblem, setWriteProblem] = useState<string | null>(null);
  const retry = useAtomSet(model.matchRetry);
  const revision = String(vocabularyRevision ?? "");
  const vocabularyResult = useAtomValue(model.matchVocabulary(revision));
  const loading =
    AsyncResult.isInitial(vocabularyResult) || vocabularyResult.waiting;
  const values = AsyncResult.isSuccess(vocabularyResult)
    ? vocabularyResult.value
    : NO_VALUES;
  const problem = AsyncResult.isFailure(vocabularyResult)
    ? m.workbench_example_failed()
    : null;
  const filter = useMemo(
    () => (match === undefined ? null : composeFilterTree(match)),
    [match],
  );
  const test = useMatchTest(item?.id ?? null, filter?.text ?? null, revision);
  const answer = typeof test === "object" ? test : null;
  const span = answer?.kind === "problem" ? answer.span : undefined;
  const faulty = span
    ? filter?.leaves.find(({ from, to }) => span.from >= from && span.to <= to)
    : undefined;
  const placed = useMemo(
    () =>
      filter && faulty && span
        ? {
            path: faulty.path,
            fault: {
              text: filter.text.slice(faulty.from, faulty.to),
              span: {
                from: span.from - faulty.from,
                to: span.to - faulty.from,
              },
            },
          }
        : null,
    [filter, faulty, span],
  );
  const locale = runtime.getLocale();
  const custom = useCustomFieldNames(revision);
  const schema = schemaLocale(locale);
  const expression = useMemo(() => {
    const labels = FIELD_LABELS[schema];
    return datasetVocabulary(ITEMS, {
      label: (path) => labels[path],
      custom,
    });
  }, [schema, custom]);
  const vocabulary = useMemo(
    () => ({
      ...filterVocabulary("items", {
        values,
        label: (field) =>
          isDatasetFieldKind(field.kind)
            ? FIELD_LABELS[schema][field.path]
            : undefined,
        issue: (path) =>
          faulty &&
          answer?.kind === "problem" &&
          placeKey(path) === placeKey(faulty.path)
            ? answer.message
            : null,
        fault: (path) =>
          placed && placeKey(path) === placeKey(placed.path)
            ? placed.fault
            : undefined,
      }),
      expression,
    }),
    [values, schema, faulty, answer, placed, expression],
  );
  function write(next: MatchTree | undefined) {
    const saved = controller.setMatch(next);
    setWriteProblem(saved ? null : m.workbench_match_source_only());
    return saved;
  }
  const reason =
    controller.document?.manifest.id === "default"
      ? m.workbench_match_default()
      : !readable
        ? m.workbench_match_source_only()
        : test === "failed"
          ? m.workbench_example_failed()
          : answer?.kind === "missing"
            ? m.workbench_match_missing_facts()
            : answer?.kind === "unavailable"
              ? m.workbench_match_example_unavailable()
              : answer?.kind === "problem" && !faulty
                ? answer.message
                : null;
  const matched = answer?.kind === "result" && answer.matched;
  const pending = filter !== null && test === undefined;
  const failed = problem ?? reason;
  const resultMessage = !item
    ? m.workbench_match_choose_item()
    : (exampleMessage ??
      (loading || pending ? m.workbench_loading_item() : null) ??
      (failed
        ? failed
        : matched
          ? m.workbench_match_result_yes()
          : m.workbench_match_result_no()));
  const resultState = !item
    ? "no-selection"
    : onRetry || (!loading && failed)
      ? "error"
      : exampleMessage || loading || pending
        ? "loading"
        : matched
          ? "match"
          : "no-match";
  return (
    <section
      data-part="pane"
      className={matchPane()}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
        if (
          event.key.toLowerCase() === "z" ||
          event.key.toLowerCase() === "y"
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey || event.key.toLowerCase() === "y")
            controller.redo();
          else controller.undo();
        }
      }}
    >
      <p>
        {m.workbench_match_conditions_desc()} <TabDocsLink tab="match" />
      </p>
      <MatchEditor
        value={match}
        vocabulary={vocabulary}
        onChange={write}
        disabled={
          controller.readOnly ||
          !readable ||
          controller.document?.manifest.id === "default"
        }
      />
      <div data-part="actions" className={matchActions()}>
        <p
          role="status"
          data-part="result"
          data-state={resultState}
          className="zt:text-xs zt:leading-normal zt:text-muted-foreground"
        >
          {resultMessage}
        </p>
        <ExampleActions
          chooseLabel={m.workbench_choose_match_item()}
          onChooseItem={onChooseItem}
          onRetry={
            onRetry ??
            (problem || test === "failed"
              ? () => retry((value) => value + 1)
              : undefined)
          }
        />
      </div>
      {writeProblem && <p role="alert">{writeProblem}</p>}
    </section>
  );
}

function useMatchTest(
  indexedKey: string | null,
  filter: string | null,
  revision: string,
): WorkbenchMatchResult | "failed" | undefined {
  const model = useWorkbenchModel();
  const answer = useAtomValue(
    indexedKey === null || filter === null
      ? NO_TEST
      : model.matchTest(JSON.stringify([indexedKey, filter, revision])),
  );
  return AsyncResult.isSuccess(answer) ? answer.value : undefined;
}

const NO_LOOK: MatchLook = {};

export function MatchEditor<Row extends LabelledRow>({
  value,
  onChange,
  vocabulary,
  disabled = false,
  look = NO_LOOK,
  draft,
  onDraft,
}: {
  value: MatchFilter | undefined;
  onChange: (next: MatchTree | undefined) => boolean;
  vocabulary: MatchVocabulary<Row>;
  disabled?: boolean;
  look?: MatchLook;
  draft?: ConditionGroup<Row>;
  onDraft?: (next: ConditionGroup<Row>) => void;
}) {
  const [root, setRootState] = useState<ConditionGroup<Row>>(() =>
    draft &&
    fitsVocabulary(draft, vocabulary) &&
    storesFilter(draft, value, vocabulary)
      ? draft
      : fromFilter(value, vocabulary),
  );
  const shown = useRef(root);
  function setRoot(next: ConditionGroup<Row>) {
    shown.current = next;
    setRootState(next);
  }
  const latest = useRef(vocabulary);
  useLayoutEffect(() => {
    shown.current = root;
    latest.current = vocabulary;
  });
  useLayoutEffect(() => {
    if (
      fitsVocabulary(shown.current, latest.current) &&
      storesFilter(shown.current, value, latest.current)
    )
      return;
    setRoot(fromFilter(value, latest.current));
  }, [value]);
  const fits = fitsVocabulary(root, vocabulary);
  const tree = fits ? root : fromFilter(value, vocabulary);
  if (!fits) setRootState(tree);
  function change(next: ConditionGroup<Row>) {
    const settled = settle(next, vocabulary);
    setRoot(settled);
    onDraft?.(settled);
    const { filter } = storedFilter(settled, vocabulary);
    if (JSON.stringify(filter) === JSON.stringify(value)) return;
    if (!onChange(filter)) setRoot(fromFilter(value, vocabulary));
  }
  const { places } = storedFilter(tree, vocabulary);
  const reorder = useReorder({
    disabled,
    accepts: (from, group) => canMove(tree, from, group),
    onMove: (from, to) => {
      const next = moveAt(tree, from, to);
      if (next === tree) return false;
      change(next);
      return true;
    },
  });
  return (
    <MatchLookContext value={look}>
      <fieldset
        disabled={disabled}
        data-part="fieldset"
        className={
          look.fieldset ??
          "zt:flex zt:min-w-0 zt:flex-col zt:items-start zt:gap-4 zt:border-0 zt:p-0"
        }
        {...reorder.list}
      >
        <Group
          root={tree}
          group={tree}
          path={[]}
          places={places}
          vocabulary={vocabulary}
          reorder={reorder}
          onChange={change}
        />
      </fieldset>
    </MatchLookContext>
  );
}

function Group<Row extends LabelledRow>({
  root,
  group,
  path,
  places,
  vocabulary,
  reorder,
  onChange,
}: {
  root: ConditionGroup<Row>;
  group: ConditionGroup<Row>;
  path: ConditionPath;
  places: ReadonlyMap<string, FilterPath>;
  vocabulary: MatchVocabulary<Row>;
  reorder: Reorder;
  onChange: (root: ConditionGroup<Row>) => void;
}) {
  const look = useMatchLook();
  const inside = groupVocabulary(group, vocabulary);
  const stored = places.get(placeKey(path));
  const issue = stored && vocabulary.issue?.(stored);
  const rows = useRef<HTMLUListElement>(null);
  const focusAdded = useRef(false);
  useEffect(() => {
    if (!focusAdded.current) return;
    focusAdded.current = false;
    rows.current
      ?.querySelector<HTMLElement>(
        ":scope > li:last-child [data-condition-row] :is(select, button[aria-label])",
      )
      ?.focus();
  }, [group.conditions.length]);
  return (
    <div
      data-part="group"
      data-state={path.length > 0 ? "nested" : "root"}
      className={look("group", matchGroup())}
      {...reorder.group(path, group.conditions.length)}
    >
      <div
        data-part="actions"
        data-state={"header"}
        className={look("actions", matchActions())}
        {...reorder.header(path)}
      >
        {group.match === "annotation" ? (
          <AnnotationHead />
        ) : (
          <MatchSelect
            aria-label={m.workbench_match_match()}
            value={group.match}
            onChange={(value) =>
              onChange(
                updateGroup(root, path, (node) => ({
                  ...node,
                  match:
                    value === "any" ? "any" : value === "none" ? "none" : "all",
                })),
              )
            }
            options={[
              { value: "all", label: m.workbench_match_match_all() },
              { value: "any", label: m.workbench_match_match_any() },
              { value: "none", label: m.workbench_match_match_none() },
            ]}
          />
        )}
        {path.length > 0 && (
          <button
            data-part="icon-button"
            className={matchIconButton()}
            type="button"
            {...tooltipAttrs(m.workbench_match_remove_group())}
            onClick={() => onChange(removeAt(root, path))}
          >
            <Icon name="trash-2" />
          </button>
        )}
      </div>
      <ul
        ref={rows}
        data-part="rows"
        className={look(
          "rows",
          "zt:flex zt:flex-col zt:gap-2 zt:list-none zt:m-0 zt:p-0",
        )}
        {...reorder.rows(path)}
      >
        {group.conditions.map((node, index) => (
          <li
            key={index}
            data-part="row"
            data-state={isGroup(node) ? "group" : "condition"}
            className={look("row", matchRow())}
            {...reorder.row([...path, index], group.conditions.length)}
          >
            <span
              data-part="handle"
              className={look("handle", matchHandle())}
              {...tooltipAttrs(m.workbench_drag_to_reorder())}
              {...reorder.handle([...path, index], group.conditions.length)}
            >
              <Icon name="grip-vertical" />
            </span>
            {!isGroup(node) && (
              <span
                data-part="conjunction"
                className={look("conjunction", matchConjunction())}
              >
                {index === 0
                  ? m.workbench_match_conjunction_where()
                  : group.match === "any" || group.match === "none"
                    ? m.workbench_match_conjunction_or()
                    : m.workbench_match_conjunction_and()}
              </span>
            )}
            {isGroup(node) ? (
              <Group
                root={root}
                group={node}
                path={[...path, index]}
                places={places}
                vocabulary={vocabulary}
                reorder={reorder}
                onChange={onChange}
              />
            ) : (
              <Row
                condition={node}
                stored={places.get(placeKey([...path, index])) ?? null}
                vocabulary={inside}
                onChange={(next) =>
                  onChange(replaceAt(root, [...path, index], next))
                }
                onRemove={() => onChange(removeAt(root, [...path, index]))}
              />
            )}
          </li>
        ))}
      </ul>
      <div
        data-part="actions"
        data-state={"footer"}
        className={look("actions", matchActions())}
      >
        <button
          data-part="button"
          className={look("button", matchButton())}
          type="button"
          onClick={() => {
            focusAdded.current = true;
            onChange(appendAt(root, path, placeholderRow(inside)));
          }}
        >
          <Icon name="plus" />
          {m.workbench_match_add_condition()}
        </button>
        {group.match !== "annotation" && (
          <button
            data-part="button"
            className={look("button", matchButton())}
            type="button"
            onClick={() =>
              onChange(appendAt(root, path, freshGroup(vocabulary, "all")))
            }
          >
            <Icon name="plus" />
            {m.workbench_match_add_group()}
          </button>
        )}
        {group.match !== "annotation" && vocabulary.annotation && (
          <button
            data-part="button"
            className={look("button", matchButton())}
            type="button"
            onClick={() =>
              onChange(
                appendAt(root, path, freshGroup(vocabulary, "annotation")),
              )
            }
          >
            <Icon name="plus" />
            {m.workbench_match_add_annotation_group()}
          </button>
        )}
      </div>
      {issue && <ConditionIssue message={issue} />}
    </div>
  );
}

function Row<Row extends LabelledRow>({
  condition,
  stored,
  vocabulary,
  onChange,
  onRemove,
}: {
  condition: RowCondition<Row>;
  stored: FilterPath | null;
  vocabulary: MatchVocabulary<Row>;
  onChange: (condition: EditorCondition<Row>) => void;
  onRemove: () => void;
}) {
  const look = useMatchLook();
  const issue = stored === null ? null : (vocabulary.issue?.(stored) ?? null);
  const place = stored === null ? null : placeKey(stored);
  const findFault = vocabulary.fault;
  const fault = useMemo(
    () => (stored === null ? undefined : findFault?.(stored)),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `place` stands for `stored`, a new array on each render
    [findFault, place],
  );
  const visual = isExpression(condition)
    ? condition.text.trim() === ""
      ? placeholderRow(vocabulary)
      : asVisual(condition.text, vocabulary)
    : null;
  const editVisually =
    visual === null
      ? m.workbench_match_edit_visually_unavailable()
      : m.workbench_match_edit_visually();
  const kind = isExpression(condition)
    ? undefined
    : vocabulary.kinds.find((entry) => entry.kind === condition.kind);
  return (
    <div
      data-part="condition"
      className="zt:col-start-3 zt:min-w-0"
      data-condition-row=""
    >
      <div
        data-part="statement"
        data-state={issue ? "error" : undefined}
        data-invalid={
          isExpression(condition) && issue !== null ? "" : undefined
        }
        className={look("statement", matchStatement())}
      >
        <div data-part="fields" className={matchFields()}>
          {!isExpression(condition) && (
            <div
              data-part="predicate"
              data-state={
                kind?.icon != null && kind?.icon !== false && kind?.icon !== ""
                  ? "icon"
                  : undefined
              }
              className={look("predicate", matchPredicate())}
            >
              <MatchSelect
                searchable
                aria-label={m.workbench_match_condition_kind()}
                value={condition.kind}
                options={offeredKinds(vocabulary, condition.kind).map(
                  (entry) => ({
                    value: entry.kind,
                    label: entry.label,
                    icon: entry.icon,
                    detail: entry.detail,
                    searchTerms: entry.searchTerms,
                  }),
                )}
                onChange={(next) =>
                  onChange(freshRow(vocabulary, next as Row["kind"]))
                }
              />
              {kind?.renderOperator?.({ condition, onChange })}
            </div>
          )}
          <div data-part="value" className={matchValue()}>
            {isExpression(condition) ? (
              <MatchExpressionInput
                aria-label={m.workbench_match_expression()}
                aria-invalid={issue !== null}
                placeholder={m.workbench_match_expression_placeholder()}
                value={condition.text}
                vocabulary={vocabulary.expression}
                fault={fault}
                onChange={(text) => onChange({ kind: "expression", text })}
              />
            ) : (
              kind?.renderValue({ condition, onChange })
            )}
          </div>
        </div>
        <div data-part="actions" className={look("actions", matchActions())}>
          {isExpression(condition) ? (
            <button
              data-part="icon-button"
              className={matchIconButton()}
              type="button"
              aria-disabled={visual === null || undefined}
              {...tooltipAttrs(editVisually)}
              onClick={() => {
                if (visual) onChange(visual);
              }}
            >
              <Icon name="sliders-horizontal" />
            </button>
          ) : (
            <button
              data-part="icon-button"
              className={matchIconButton()}
              type="button"
              {...tooltipAttrs(m.workbench_match_edit_as_expression())}
              onClick={() => onChange(asExpression(condition, vocabulary))}
            >
              <Icon name="code" />
            </button>
          )}
          <button
            data-part="icon-button"
            className={matchIconButton()}
            type="button"
            {...tooltipAttrs(m.workbench_match_remove_condition())}
            onClick={onRemove}
          >
            <Icon name="trash-2" />
          </button>
        </div>
      </div>
      {issue && <ConditionIssue message={issue} />}
    </div>
  );
}

function ConditionIssue({ message }: { message: string }) {
  const look = useMatchLook();
  return (
    <p
      role="alert"
      data-part="error"
      className={look(
        "error",
        "zt:pt-1 zt:text-xs zt:leading-normal zt:text-pretty zt:text-(--text-error)",
      )}
    >
      {message}
    </p>
  );
}

function AnnotationHead() {
  return (
    <span className="zt:flex zt:min-h-(--input-height) zt:items-center zt:gap-(--size-2-2) zt:ps-(--size-2-3) zt:text-sm">
      <Icon name="highlighter" />
      {m.workbench_match_match_annotation()}
    </span>
  );
}

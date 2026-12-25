import { useMemo, useRef, useState } from "react";

import { parseExpression } from "@zotlit/filter-expression";
import { FORMULA_NAME, nameDictionary } from "@zotlit/item-query";
import {
  Chooser,
  useChooserPage,
  useChooserPageText,
} from "@zotlit/obsidian-kit/components/chooser.tsx";
import type { ChooserPageMenuItem } from "@zotlit/obsidian-kit/components/chooser.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PlacedFault } from "@zotlit/template-workbench/core/language/index.ts";
import { MatchExpressionInput } from "@zotlit/template-workbench/obsidian/workbench-ui/index.tsx";

import {
  expressionVocabulary,
  useViewCustomFields,
} from "./expression-vocabulary.ts";
import { shownFile, useQueryViewState } from "./model.ts";
import type { FormulaIssue } from "./results.ts";
import { formulaIssuesOf } from "./results.ts";
import type { PropertyEntry } from "./view-properties.ts";
import { fieldLabel, useViewProperties } from "./view-properties.ts";
import type { QueryView } from "./view.tsx";

import { displayName, formulaProperty } from "#core/query-view/query-file.ts";
import { boundRecords } from "#obsidian/query-view/context-hint.ts";

const FORMULA_SAVE_DELAY = 250;

export function formulaNameIssue(
  name: string,
  taken: Readonly<Record<string, string>>,
): string | null {
  if (name === "") return m.query_view_formula_name_empty();
  if (!FORMULA_NAME.test(name)) return m.query_view_formula_name_invalid();
  if (Object.hasOwn(taken, name)) return m.query_view_formula_name_taken();
  return null;
}

export interface FormulaRunFault extends FormulaIssue {
  readonly saved: string;
}

export interface FormulaCheck {
  readonly issue: string | null;
  readonly syntax: "valid" | "invalid";
  readonly fault?: PlacedFault;
}

export const SYNTAX_WORDS: ReadonlyMap<string, () => string> = new Map([
  ["a name", m.query_view_formula_takes_name],
  ["a number", m.query_view_formula_takes_number],
  ["a string", m.query_view_formula_takes_text],
  ["a regular expression", m.query_view_formula_takes_regexp],
  ["end of filter", m.query_view_formula_takes_end],
]);

export function formulaCheck(
  text: string,
  run: FormulaRunFault | null,
): FormulaCheck {
  if (text.trim() === "")
    return {
      issue: m.query_view_formula_expression_empty(),
      syntax: "invalid",
    };
  const { error } = parseExpression(text);
  if (error) {
    const expected = error.expected
      .map((word) => SYNTAX_WORDS.get(word)?.() ?? word)
      .join(", ");
    const issue =
      error.found === null
        ? m.query_view_formula_syntax_end({ expected })
        : m.query_view_formula_syntax({ found: error.found, expected });
    return { issue, syntax: "invalid" };
  }
  if (run === null || run.saved !== text)
    return { issue: null, syntax: "valid" };
  return {
    issue: run.message,
    syntax: "valid",
    ...(run.place && { fault: run.place }),
  };
}

export function formulaSyntaxIssue(text: string): string | null {
  return formulaCheck(text, null).issue;
}

function PageHeader({
  title,
  menu,
}: {
  title: string;
  menu?: readonly ChooserPageMenuItem[];
}) {
  return (
    <Chooser.PageHeader
      title={title}
      backLabel={m.query_view_back()}
      closeLabel={m.query_view_close()}
      actions={
        menu && (
          <Chooser.PageMenu label={m.query_view_more_options()} items={menu} />
        )
      }
    />
  );
}

function DisplayNameField({
  property,
  value,
  onChange,
  onBlur,
}: {
  property: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
}) {
  return (
    <Chooser.PageField
      label={m.query_view_display_name()}
      description={m.query_view_display_name_desc({
        label: fieldLabel(property),
      })}
    >
      <input
        type="text"
        value={value}
        placeholder={fieldLabel(property)}
        data-query-display-name=""
        onInput={(event) => onChange(event.currentTarget.value)}
        onBlur={onBlur}
      />
    </Chooser.PageField>
  );
}

function ExpressionField({
  view,
  formula,
  value,
  onChange,
  onBlur,
  check: { issue, syntax, fault },
}: {
  view: QueryView;
  formula: string | null;
  value: string;
  onChange: (value: string, win: Window) => void;
  onBlur?: () => void;
  check: FormulaCheck;
}) {
  const properties = useViewProperties(view);
  const dataset = useQueryViewState(view, (s) => s.saved?.from);
  const formulas = useQueryViewState(view, (s) => s.file?.formulas);
  const custom = useViewCustomFields();
  const vocabulary = useMemo(
    () =>
      expressionVocabulary({
        dataset,
        properties,
        formulas: Object.fromEntries(
          Object.entries(formulas ?? {}).filter(([name]) => name !== formula),
        ),
        context: boundRecords(view.contextSource),
        custom,
      }),
    [dataset, properties, formulas, formula, view, custom],
  );
  return (
    <>
      <Chooser.PageField
        label={m.query_view_formula_expression()}
        description={value === "" && m.query_view_formula_expression_desc()}
        after={
          value !== "" && (
            <span
              className={cn(
                "zt:flex zt:items-start zt:gap-1 zt:text-xs",
                issue === null
                  ? "zt:text-(--text-success)"
                  : "zt:text-(--text-error)",
              )}
              data-query-formula-syntax={syntax}
            >
              <span className="zt:flex zt:h-lh zt:shrink-0 zt:items-center">
                <Icon
                  name={issue === null ? "circle-check" : "x-circle"}
                  size="xs"
                />
              </span>
              {issue === null ? (
                m.query_view_formula_valid()
              ) : (
                <span data-query-formula-message="">{issue}</span>
              )}
            </span>
          )
        }
      >
        <MatchExpressionInput
          vocabulary={vocabulary}
          lines={3}
          aria-invalid={value !== "" && issue !== null}
          value={value}
          fault={fault}
          data-query-formula-expression=""
          onChange={onChange}
          onBlur={onBlur}
        />
      </Chooser.PageField>
    </>
  );
}

function PropertyDisplayName({
  view,
  property,
  formula,
}: {
  view: QueryView;
  property: string;
  formula: string | null;
}) {
  const saved = useQueryViewState(
    view,
    (s) => (s.file && displayName(s.file, property)) ?? "",
  );
  const [name, setName, save] = useChooserPageText(saved, (typed) => {
    const file = view.state.getState().file;
    if (
      !file ||
      (formula !== null && !Object.hasOwn(file.formulas ?? {}, formula))
    )
      return false;
    return (
      typed.trim() === (displayName(file, property) ?? "") ||
      view.document.renameProperty(property, typed)
    );
  });
  return (
    <DisplayNameField
      property={property}
      value={name}
      onChange={setName}
      onBlur={save}
    />
  );
}

const ownEntry = <T,>(
  dictionary: Readonly<Record<string, T>>,
  name: string,
): T | undefined =>
  Object.hasOwn(dictionary, name) ? dictionary[name] : undefined;

function FormulaText({ view, name }: { view: QueryView; name: string }) {
  const saved = useQueryViewState(view, (s) => s.file?.formulas?.[name] ?? "");
  const issue = useQueryViewState(view, (s) =>
    ownEntry(formulaIssuesOf(s), name),
  );
  const pending = useRef<{ win: Window; timer: number } | null>(null);
  const [text, setText, commit] = useChooserPageText(saved, (typed) => {
    if (pending.current)
      pending.current.win.clearTimeout(pending.current.timer);
    pending.current = null;
    const now = view.state.getState().file?.formulas?.[name];
    if (now === undefined) return false;
    if (typed === now) return true;
    return (
      formulaSyntaxIssue(typed) === null &&
      view.document.saveFormula(name, typed)
    );
  });
  const check = useMemo(
    () => formulaCheck(text, issue === undefined ? null : { ...issue, saved }),
    [text, saved, issue],
  );
  return (
    <ExpressionField
      view={view}
      formula={name}
      value={text}
      check={check}
      onChange={(next, win) => {
        setText(next);
        if (pending.current)
          pending.current.win.clearTimeout(pending.current.timer);
        pending.current = {
          win,
          timer: win.setTimeout(commit, FORMULA_SAVE_DELAY),
        };
      }}
      onBlur={commit}
    />
  );
}

export function PropertyPage({
  view,
  entry,
  shown,
  onShownChange,
}: {
  view: QueryView;
  entry: PropertyEntry;
  shown: boolean;
  onShownChange: (shown: boolean) => void;
}) {
  const { back } = useChooserPage();
  const formula = useQueryViewState(view, (s) =>
    entry.formula !== null &&
    Object.hasOwn(s.file?.formulas ?? {}, entry.formula)
      ? entry.formula
      : null,
  );
  const menu: ChooserPageMenuItem[] = [
    shown
      ? {
          title: m.query_view_property_hide(),
          icon: "eye-off",
          hook: "hide",
          onSelect: () => onShownChange(false),
        }
      : {
          title: m.query_view_property_show(),
          icon: "eye",
          hook: "show",
          onSelect: () => onShownChange(true),
        },
  ];
  if (formula !== null)
    menu.push({
      title: m.query_view_formula_remove(),
      icon: "trash-2",
      warning: true,
      hook: "remove-formula",
      onSelect: () => {
        if (view.document.removeFormula(formula)) back();
      },
    });
  return (
    <>
      <PageHeader
        title={m.query_view_property_edit_title({ name: entry.label })}
        menu={menu}
      />
      <Chooser.PageForm data-query-property-page={entry.path}>
        <PropertyDisplayName
          view={view}
          property={entry.path}
          formula={entry.formula}
        />
        {formula !== null && <FormulaText view={view} name={formula} />}
      </Chooser.PageForm>
    </>
  );
}

export function NewFormulaPage({ view }: { view: QueryView }) {
  const { replacePage } = useChooserPage();
  const file = useQueryViewState(view, shownFile);
  const formulas = file?.formulas ?? nameDictionary<string>();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  const nameIssue = formulaNameIssue(name, formulas);
  const syntax = useMemo(() => formulaCheck(text, null), [text]);
  const syntaxIssue = syntax.issue;
  const save = () => {
    if (nameIssue !== null || syntaxIssue !== null) return;
    if (view.document.saveFormula(name, text, label))
      replacePage(formulaProperty(name));
  };
  return (
    <>
      <PageHeader title={m.query_view_formula_add()} />
      <Chooser.PageForm>
        <form
          className="zt:contents"
          data-query-formula-page=""
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Chooser.PageField
            label={m.query_view_formula_name()}
            description={
              name !== "" && nameIssue !== null
                ? nameIssue
                : m.query_view_formula_name_desc({ name: name || "…" })
            }
            invalid={name !== "" && nameIssue !== null}
          >
            <input
              type="text"
              value={name}
              spellCheck={false}
              aria-invalid={name !== "" && nameIssue !== null}
              data-query-formula-name=""
              onInput={(event) => setName(event.currentTarget.value.trim())}
            />
          </Chooser.PageField>
          <ExpressionField
            view={view}
            formula={null}
            value={text}
            onChange={setText}
            check={syntax}
          />
          <DisplayNameField
            property={formulaProperty(name || "…")}
            value={label}
            onChange={setLabel}
          />
          <Button
            variant="cta"
            className="zt:self-end"
            disabled={nameIssue !== null || syntaxIssue !== null}
            data-query-formula-save=""
            onClick={save}
          >
            {m.query_view_formula_save()}
          </Button>
        </form>
      </Chooser.PageForm>
    </>
  );
}

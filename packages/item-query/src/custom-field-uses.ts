import type { ItemQueryErrorLocation } from "./error.ts";
import { ItemQueryError } from "./error.ts";
import type { ItemQueryFault, Span } from "./fault.ts";
import type { FilterPlan } from "./filter-plan.ts";
import type { FormulaSourceFault } from "./formulas.ts";
import type { LoadRequest } from "./record-loader.ts";

interface ExpressionUse {
  readonly name: string;
  readonly bare: boolean;
  readonly deferred?: Extract<ItemQueryFault, { kind: "unknown" }>;
  readonly dotted?: boolean;
  readonly at: Span;
}

function expressionUse(
  {
    name,
    bare,
    from,
    to,
    deferred,
    dotted,
  }: FilterPlan["customFields"][number],
  known: ReadonlySet<string>,
): ExpressionUse {
  return dotted && !known.has(name) && known.has(dotted.name)
    ? {
        name: dotted.name,
        bare,
        dotted: true,
        at: { from: dotted.from, to: dotted.to },
      }
    : { name, bare, deferred, at: { from, to } };
}

function isMissing(
  { name, deferred, dotted }: Omit<ExpressionUse, "at">,
  known: ReadonlySet<string>,
): boolean {
  return Boolean(dotted || deferred || !known.has(name));
}

function missingFault(
  names: readonly string[],
  { name, bare, deferred, dotted }: Omit<ExpressionUse, "at">,
  at: Span,
): ItemQueryFault {
  return deferred && !names.includes(name)
    ? deferred
    : {
        kind: "unknown",
        role: bare && !deferred && !dotted ? "field" : "custom-field",
        name,
        at,
        customFields: names,
        ...(deferred || dotted ? { dotted: true } : {}),
      };
}

export function missingCustomField(
  plan: Pick<FilterPlan, "customFields">,
  names: readonly string[],
): FormulaSourceFault | null {
  const known = new Set(names);
  for (const use of plan.customFields) {
    const read = expressionUse(use, known);
    if (isMissing(read, known))
      return { fault: missingFault(names, read, read.at), at: read.at };
  }
  return null;
}

interface CustomFieldUse extends Omit<ExpressionUse, "at"> {
  readonly location: ItemQueryErrorLocation;
  readonly argumentText?: string;
}

export function customFieldError(
  plan: LoadRequest<unknown>,
  names: readonly string[],
) {
  const { dataset, filter, paths, group, formulas = [] } = plan;
  const known = new Set(names);
  const expressionUses = (
    uses: NonNullable<typeof filter>["customFields"],
    at: Pick<ItemQueryErrorLocation, "argument" | "path">,
    argumentText: string,
  ) =>
    uses.map((use): CustomFieldUse => {
      const { at: span, ...read } = expressionUse(use, known);
      return { ...read, location: { ...at, span }, argumentText };
    });
  const customFields: CustomFieldUse[] = [
    ...expressionUses(
      filter?.customFields ?? [],
      { argument: "filter" },
      plan.query.filter ?? "",
    ),
    ...paths.flatMap(({ customField: name, text }): CustomFieldUse[] =>
      name === null
        ? []
        : [
            {
              name,
              bare: false,
              location: {
                argument: "fields",
                index: plan.query.fields.indexOf(text),
                path: `fields[${plan.query.fields.indexOf(text)}]`,
              },
              argumentText: JSON.stringify(plan.query.fields),
            },
          ],
    ),
    ...(group && group.customField !== null
      ? [
          {
            name: group.customField,
            bare: false,
            location: {
              argument: "group" as const,
              span: { from: 0, to: group.text.length },
            },
            argumentText: group.text,
          },
        ]
      : []),
    ...formulas.flatMap((formula) =>
      expressionUses(
        formula.plan.customFields,
        { argument: "formulas", path: formula.name },
        formula.text,
      ),
    ),
  ];
  const missing = customFields.find((use) => isMissing(use, known));
  if (!missing) return null;
  const { location, argumentText } = missing;
  return ItemQueryError.make({
    dataset,
    location,
    ...(argumentText === undefined ? {} : { argumentText }),
    fault: missingFault(names, missing, location.span ?? { from: 0, to: 0 }),
  });
}

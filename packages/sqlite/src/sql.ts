export type SqlValue = string | number | bigint | Uint8Array | null;

export class Sql<Row = unknown> {
  declare readonly "~row"?: Row;
  readonly text: string;
  readonly values: readonly SqlValue[];

  constructor(text: string, values: readonly SqlValue[] = []) {
    this.text = text;
    this.values = values;
  }
}

function tag<Row = unknown>(
  strings: TemplateStringsArray,
  ...parts: readonly (SqlValue | Sql)[]
): Sql<Row> {
  let text = strings[0]!;
  const values: SqlValue[] = [];
  for (const [index, part] of parts.entries()) {
    if (part instanceof Sql) {
      text += part.text;
      values.push(...part.values);
    } else {
      text += "?";
      values.push(part);
    }
    text += strings[index + 1]!;
  }
  return new Sql(text, values);
}

function join(parts: readonly (SqlValue | Sql)[], separator = ", "): Sql {
  const pieces = parts.map((part) => tag`${part}`);
  return new Sql(
    pieces.map((piece) => piece.text).join(separator),
    pieces.flatMap((piece) => piece.values),
  );
}

/**
 * Writes a statement whose text changes from call to call. A `Sql` in the
 * template is written as its own text; every other value is bound as a parameter.
 */
export const sql = Object.assign(tag, {
  /** SQL text as it is. Give it no text from outside the program. */
  raw: <Row = unknown>(text: string): Sql<Row> => new Sql(text),
  identifier: (name: string): Sql => new Sql(`"${name.replaceAll('"', '""')}"`),
  join,
});

export type JsonText<Value> = string & { readonly "~json"?: Value };

export function parseJson<Value>(text: JsonText<Value>): Value {
  return JSON.parse(text) as Value;
}

export function query<Params, Row>(
  text: string,
  parameterNames: readonly (keyof Params & string)[],
): (params: Params) => Sql<Row> {
  if (parameterNames.length === 0) {
    const statement = new Sql<Row>(text);
    return () => statement;
  }
  return (params) =>
    new Sql(
      text,
      parameterNames.map((name) => params[name] as SqlValue),
    );
}

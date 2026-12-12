const parameters: unique symbol = Symbol("CliInput");

/** The parameters of one zotlit:* call; `decodeCliParams` alone reads them. */
export interface CliInput {
  readonly [parameters]: Readonly<Record<string, string>>;
}

export function cliInput(data: Readonly<Record<string, string>>): CliInput {
  return { [parameters]: data };
}

export function readCliInput(
  input: CliInput,
): Readonly<Record<string, string>> {
  return input[parameters];
}

import { LiquidError } from "liquidjs";

/** A failure of a parse that read one template source that ZotLit holds. */
export interface TemplateParseFailure {
  /** The engine's message, without Liquid's `, file:<name>, line, col` suffix. */
  readonly message: string;
  /** The template source that the parse read. */
  readonly source: string;
  /** The facade's name for that template; absent for a JSON-e expression. */
  readonly name?: string;
  /** Where the engine stopped in `source`, when the engine gives a position. */
  readonly offset?: number;
}

const failures = new WeakMap<object, TemplateParseFailure>();

/**
 * Parses or compiles a template source that ZotLit holds: a template of the
 * facade, or a JSON-e expression of a property. A parse receives
 * the source and no render data, so the error it throws quotes template text
 * only; this records that error with the source it read. `wrap` lets the
 * caller throw its own error in place of the engine's: the record is made for
 * the error that leaves this call.
 */
export function parseTemplateSource<T>(
  { source, name }: { readonly source: string; readonly name?: string },
  parse: () => T,
  wrap: (error: unknown) => unknown = (error) => error,
): T {
  try {
    return parse();
  } catch (error) {
    const thrown = wrap(error);
    if (thrown !== null && typeof thrown === "object")
      failures.set(thrown, {
        message: engineMessage(error),
        source,
        ...(name === undefined ? {} : { name }),
        ...offsetIn(error, source),
      });
    throw thrown;
  }
}

/** The record of an error that `parseTemplateSource` threw, read from that error object itself. */
export function templateParseFailure(
  error: unknown,
): TemplateParseFailure | undefined {
  return error !== null && typeof error === "object"
    ? failures.get(error)
    : undefined;
}

function engineMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (!(error instanceof LiquidError)) return error.message;
  const original: unknown = (error as { originalError?: unknown })
    .originalError;
  if (original instanceof Error) return engineMessage(original);
  const { token } = error;
  const [line, col] = token.getPosition();
  const suffix = `${token.file ? `, file:${token.file}` : ""}, line:${line}, col:${col}`;
  return error.message.endsWith(suffix)
    ? error.message.slice(0, -suffix.length)
    : error.message;
}

function offsetIn(error: unknown, source: string): { offset?: number } {
  if (!(error instanceof LiquidError)) return {};
  const { token } = error;
  return token.input === source ? { offset: token.begin } : {};
}

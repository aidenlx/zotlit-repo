/** The render function of json-e's source modules, which share their classes with the parser and errors. */
export default function jsonE(
  template: Readonly<Record<string, unknown>> | string,
  context: Readonly<Record<string, unknown>>,
): unknown;

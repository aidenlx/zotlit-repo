export function readPropertiesValue(
  properties: string,
  key: string,
  file: string,
): string {
  const values = logicalLineStarts(properties)
    .filter((line) => line.startsWith(key))
    .map((line) => line.slice(key.length).trimStart())
    .filter((rest) => rest.startsWith("=") || rest.startsWith(":"))
    .map((rest) => rest.slice(1).trimStart());
  if (values.length === 0) throw new Error(`${file} has no ${key} entry`);
  if (values.length > 1) {
    throw new Error(`${file} has more than one ${key} entry`);
  }
  const value = values[0]!;
  if (value.includes("\\")) {
    throw new Error(
      `${file}: the ${key} entry has a backslash (an escape or a continued line), which the extract does not read`,
    );
  }
  return value;
}

function logicalLineStarts(properties: string): string[] {
  const starts: string[] = [];
  let continued = false;
  for (const raw of properties.split(/\r?\n/)) {
    const line = raw.trimStart();
    const comment: boolean =
      !continued && (line.startsWith("#") || line.startsWith("!"));
    if (!continued) starts.push(line);
    const backslashes = line.length - line.replace(/\\+$/, "").length;
    continued = !comment && backslashes % 2 === 1;
  }
  return starts;
}

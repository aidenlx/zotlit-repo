import type { ParsedEnvSpecDecorator } from "@env-spec/parser";
import { parseEnvSpecDotEnvFile } from "@env-spec/parser";

const VARLOCK_DEFAULT_SENSITIVE = true;

function flag(
  decorator: ParsedEnvSpecDecorator | undefined,
  fallback: boolean,
): boolean {
  if (decorator === undefined) return fallback;
  const value: unknown = decorator.simplifiedValue;
  if (typeof value !== "boolean")
    throw new Error(
      `Write @${decorator.name} in .env.schema as true or false: the secret rule reads no other value.`,
    );
  return value;
}

export function envNames(schema: string): {
  envSecrets: string[];
  envPublic: string[];
} {
  const file = parseEnvSpecDotEnvFile(schema);
  const byDefault = flag(
    file.decoratorsObject["defaultSensitive"],
    VARLOCK_DEFAULT_SENSITIVE,
  );
  const items = Map.groupBy(file.configItems, (item) =>
    flag(item.decoratorsObject["sensitive"], byDefault),
  );
  const keys = (sensitive: boolean) =>
    (items.get(sensitive) ?? []).map((item) => item.key);
  return { envSecrets: keys(true), envPublic: keys(false) };
}

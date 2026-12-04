import type { QueryFunctionContext } from "@tanstack/react-query";

export function keepLastGood<T>(
  load: () => Promise<T>,
  hasData: (value: T) => boolean,
) {
  return async ({ client, queryKey }: QueryFunctionContext): Promise<T> => {
    const value = await load();
    if (!hasData(value) && client.getQueryData(queryKey) !== undefined)
      throw new Error("The refresh found no data; the last good value stays.");
    return value;
  };
}

import { titleOf } from "@zotlit/plugin-kernel/item-summary.ts";

export const titleOrKey = ({
  key,
  fields,
}: {
  readonly key: string;
  readonly fields: object;
}): string => titleOf(fields) ?? key;

export const titleOrKey = ({
  key,
  fields,
}: {
  readonly key: string;
  readonly fields: {
    readonly itemType: string;
    readonly title?: string | null | undefined;
  };
}): string => fields.title ?? key;

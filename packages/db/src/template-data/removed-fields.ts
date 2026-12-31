export class RemovedTemplateFieldError extends Error {
  readonly field: string;
  readonly replacement: string;

  constructor(field: string, replacement: string) {
    super(
      `Templates can no longer read '${field}', because each Zotero database has its own value for it. Use '${replacement}' instead.`,
    );
    this.name = "RemovedTemplateFieldError";
    this.field = field;
    this.replacement = replacement;
  }
}

const FIELD = "libraryID";

export function withRemovedFields<T extends object>(data: T): T {
  return Object.defineProperty(data, FIELD, {
    get() {
      throw new RemovedTemplateFieldError(FIELD, "groupID");
    },
    enumerable: false,
    configurable: true,
  });
}

export function hasRemovedFields(data: object): boolean {
  return Object.getOwnPropertyDescriptor(data, FIELD)?.get !== undefined;
}

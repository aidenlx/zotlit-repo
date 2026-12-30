export const CITE_FILTER_FILE = "zotlit-cite.lua";
export const RESOLVE_MAP_FILE = "zotlit-resolve-map.json";

export type VirtualFiles = Readonly<Record<string, string | Uint8Array>>;

export interface PandocOptions {
  readonly "output-file"?: string;
  readonly [option: string]: unknown;
}

export interface Conversion {
  readonly options: PandocOptions;
  readonly stdin: string;
  readonly files: VirtualFiles;
}

export interface ConversionResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly warningsJson: string;
  readonly outputFile?: Uint8Array | undefined;
}

export type PandocRequest =
  | { readonly kind: "load"; readonly binary: Uint8Array<ArrayBuffer> }
  | { readonly kind: "convert"; readonly conversion: Conversion };

export interface PandocResults {
  readonly load: null;
  readonly convert: ConversionResult;
}

export type PandocReply<Kind extends keyof PandocResults> = (
  | { readonly ok: true; readonly result: PandocResults[Kind] }
  | { readonly ok: false; readonly message: string }
) & {
  readonly outputLines: readonly string[];
};

export interface PandocMessage {
  readonly request: PandocRequest;
  readonly reply: MessagePort;
}

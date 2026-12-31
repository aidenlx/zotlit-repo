/** No `disableRedirects`: on iOS it opens a new URLSession, and so a new connection, for each request. */
export interface NativeHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly data?: string;
  readonly responseType: "arraybuffer";
  readonly connectTimeout: number;
  readonly readTimeout: number;
}

export interface NativeHttpAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly data: unknown;
  /** Android sets it for an answer of 400 and above. */
  readonly error?: boolean;
}

export interface CacheFile {
  readonly directory: "CACHE";
  readonly path: string;
}

export interface NativeFilesystem {
  /** With no `encoding`, `data` is base64. */
  writeFile(
    file: CacheFile & { readonly data: string; readonly recursive: true },
  ): Promise<unknown>;
  /** Rejects when the folder does not exist. */
  rmdir(folder: CacheFile & { readonly recursive: true }): Promise<unknown>;
  /** Obsidian adds it to the Capacitor plugin. */
  open(file: CacheFile & { readonly share: true }): Promise<unknown>;
}

export interface CapacitorPlugins {
  readonly CapacitorHttp: {
    request(options: NativeHttpRequest): Promise<NativeHttpAnswer>;
  };
  readonly Filesystem: NativeFilesystem;
}

interface MobilePage {
  readonly Capacitor: { readonly Plugins: CapacitorPlugins };
}

export const capacitorPlugins = (): CapacitorPlugins =>
  (window as typeof window & MobilePage).Capacitor.Plugins;

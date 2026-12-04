import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export interface FakeCanvas {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): object;
  toBlob(callback: (blob: Blob) => void): void;
}

export function fakeCanvas(canvas: FakeCanvas): HTMLCanvasElement {
  return stubService<HTMLCanvasElement>(
    "HTMLCanvasElement",
    canvas as Partial<HTMLCanvasElement>,
  );
}

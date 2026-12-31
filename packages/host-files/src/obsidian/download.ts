import { Effect, Layer } from "effect";

import { hostFiles } from "./host-files.ts";
import { HostFiles } from "./service.ts";

export const layerBrowserDownload = Layer.succeed(
  HostFiles,
  hostFiles((file) =>
    Effect.sync(() => {
      const url = URL.createObjectURL(
        new Blob([file.bytes], { type: file.type }),
      );
      const link = createEl("a", { href: url });
      link.download = file.name;
      link.hide();
      activeDocument.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      return { kind: "handed-over" };
    }),
  ),
);

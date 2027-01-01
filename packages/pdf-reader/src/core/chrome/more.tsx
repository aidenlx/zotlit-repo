/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";

import { IconButton } from "./native/icon-button.tsx";

import { useChrome } from "#/core/chrome/model.ts";

export function More(): JSX.Element {
  const { host, contributed } = useChrome();
  const { commands } = useAtomValue(contributed);
  return (
    <IconButton
      icon="lucide-more-vertical"
      part="more"
      label={host.t("pdf_reader_more_options")}
      popup="menu"
      onClick={(button) =>
        host.menu(
          button,
          commands.flatMap(({ value }) =>
            value.map(({ id, icon, name, blocked, run }) => ({
              id,
              icon,
              title: blocked === null ? name : `${name} (${blocked})`,
              disabled: blocked !== null,
              run: () => run(button),
            })),
          ),
        )
      }
    />
  );
}

/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import { RegistryContext } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";

import { ChromeContext } from "#/core/chrome/model.ts";

/** Around each root of the chrome. */
export function ChromeProvider(props: {
  readonly model: ChromeModel;
  readonly children: ComponentChildren;
}): JSX.Element {
  return (
    <RegistryContext.Provider value={props.model.registry}>
      <ChromeContext.Provider value={props.model}>
        {props.children}
      </ChromeContext.Provider>
    </RegistryContext.Provider>
  );
}

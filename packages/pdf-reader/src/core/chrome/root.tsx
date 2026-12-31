/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import { RegistryContext } from "@effect/atom-react";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ComponentChildren, PreactContext } from "preact";
import { Component, render } from "preact";

import { Shell } from "./shell.tsx";
import { Sidebar } from "./sidebar.tsx";

import { ChromeContext } from "#/core/chrome/model.ts";

export interface ChromeElements {
  readonly scroller: HTMLDivElement;
  readonly viewer: HTMLDivElement;
}

const RegistryProvider =
  RegistryContext.Provider as PreactContext<AtomRegistry.AtomRegistry>["Provider"];

class Frozen extends Component<{ readonly children: ComponentChildren }> {
  override shouldComponentUpdate(): boolean {
    return false;
  }

  override render(): ComponentChildren {
    return this.props.children;
  }
}

export function renderChrome(
  root: HTMLElement,
  model: ChromeModel,
): ChromeElements & Disposable {
  const found: { scroller?: HTMLDivElement; viewer?: HTMLDivElement } = {};
  render(
    <RegistryProvider value={model.registry}>
      <ChromeContext.Provider value={model}>
        <div
          data-zpr-part="content"
          className="zpr:relative zpr:flex zpr:min-h-0 zpr:flex-1"
        >
          <Sidebar />
          <Shell>
            <Frozen>
              <div
                data-zpr-part="scroller"
                tabIndex={-1}
                style={{ position: "absolute" }}
                className="zpr:absolute zpr:inset-0 zpr:overflow-auto zpr:pb-[calc(var(--zpr-lower-room,0px)+var(--zpr-bar-room,0px))] zpr:[scrollbar-gutter:stable] zpr:bg-desk zpr:outline-none"
                ref={(element) => {
                  if (element) found.scroller = element;
                }}
              >
                <div
                  className="pdfViewer"
                  ref={(element) => {
                    if (element) found.viewer = element;
                  }}
                />
              </div>
            </Frozen>
          </Shell>
        </div>
      </ChromeContext.Provider>
    </RegistryProvider>,
    root,
  );
  const { scroller, viewer } = found;
  if (!scroller || !viewer) {
    throw new Error("The reader chrome did not render its elements");
  }
  return {
    scroller,
    viewer,
    [Symbol.dispose]: () => {
      render(null, root);
    },
  };
}

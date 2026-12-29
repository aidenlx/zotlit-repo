// PROTOTYPE. The target design of the pane: fake data, no service. `extensions.zotlit.design-switch` shows the dev switch.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import { Effect, FiberSet, Stream } from "effect";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

import "#proto/styles.css";
import { CloudSection } from "./cloud.tsx";
import { DatabaseSection } from "./database.tsx";
import { confirmReplace, confirmStop } from "./dialogs.ts";
import { ObsidianSection } from "./obsidian.tsx";
import { LayoutContext } from "./parts.tsx";
import type { SceneChoice } from "./scenes.ts";
import {
  CLOUD_SCENES,
  DATABASE_SCENES,
  LAYOUTS,
  LIVE,
  sceneChoice,
} from "./scenes.ts";

import { CompanionPrefs } from "#prefs/index.ts";

const SCENE = "extensions.zotlit.design-scene";

interface DesignApi {
  readonly window: Window;
  readonly scene: () => SceneChoice;
  readonly setScene: (scene: SceneChoice) => void;
  readonly onScene: (listener: () => void) => () => void;
  readonly showSwitch: boolean;
}

function DevSwitch({
  scene,
  set,
}: {
  scene: SceneChoice;
  set: DesignApi["setScene"];
}) {
  const part = (key: keyof SceneChoice, table: object) => (
    <select
      class="zt-select"
      aria-label={key}
      value={scene[key]}
      onChange={(event) => set({ ...scene, [key]: event.currentTarget.value })}
    >
      {Object.keys(table).map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  );
  return (
    <div class="zt:flex zt:gap-2 zt:border-t zt:border-border zt:pt-3">
      Design state: {part("cloud", CLOUD_SCENES)}
      {part("database", DATABASE_SCENES)}
      {part("live", LIVE)}
      {part("layout", LAYOUTS)}
    </div>
  );
}

function Pane({ api }: { api: DesignApi }) {
  const [scene, setScene] = useState(api.scene);
  useEffect(() => api.onScene(() => setScene(api.scene())), [api]);
  const go = (next: Partial<SceneChoice>) =>
    api.setScene({ ...api.scene(), ...next });
  return (
    <LayoutContext.Provider value={scene.layout}>
      <ObsidianSection
        live={LIVE[scene.live]}
        onLive={(on) => go({ live: on ? "on" : "off" })}
      />
      <CloudSection
        key={scene.cloud === "just-made" ? "made" : "sync"}
        scene={CLOUD_SCENES[scene.cloud]}
        go={(cloud) => go({ cloud })}
        setUp={(otherServer) => {
          if (!otherServer) return go({ cloud: "code" });
          void confirmReplace(api.window, otherServer).then((use) => {
            if (use) go({ cloud: "code" });
          });
        }}
        stop={() => {
          void confirmStop(api.window).then((stop) => {
            if (stop) go({ cloud: "signed-out" });
          });
        }}
      />
      <DatabaseSection
        status={DATABASE_SCENES[scene.database]}
        onKeep={(on) => go({ database: on ? "updated" : "off" })}
        onUpdate={() => go({ database: "updated" })}
      />
      {api.showSwitch && <DevSwitch scene={scene} set={api.setScene} />}
    </LayoutContext.Provider>
  );
}

export const attachDesign = Effect.fnUntraced(function* ({
  root,
  window,
}: PrefsPane) {
  const prefs = yield* CompanionPrefs;
  const run = yield* FiberSet.makeRuntime();
  const api: DesignApi = {
    window,
    scene: () => sceneChoice(prefs.read(SCENE)),
    setScene: ({ cloud, database, live, layout }) =>
      void run(prefs.set(SCENE, `${cloud} ${database} ${live} ${layout}`)),
    onScene: (listener) => {
      const fiber = run(
        Stream.runForEach(prefs.changes(SCENE), () => Effect.sync(listener)),
      );
      return () => fiber.interruptUnsafe();
    },
    showSwitch: prefs.read("extensions.zotlit.design-switch") === true,
  };
  const heading = root.querySelector("h1")?.textContent;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      render(
        <>
          <h1>{heading}</h1>
          <link rel="localization" href="zotlit.ftl" />
          <Pane api={api} />
        </>,
        root,
      ),
    ),
    () => Effect.sync(() => render(null, root)),
  );
});

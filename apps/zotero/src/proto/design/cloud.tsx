// PROTOTYPE. The states of file sync with ZotLit Cloud.
import type { FailReason } from "#cloud/device-flow.ts";
import type { StorageUsage } from "#cloud/storage-usage.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { storageUsageWords } from "@zotlit/shared/storage-usage";

import {
  Button,
  focusRing,
  Live,
  muted,
  Notice,
  row,
  Section,
  t,
} from "./parts.tsx";
import type { CloudScene, CloudSceneName } from "./scenes.ts";
import { LOGIN } from "./scenes.ts";

export interface CloudActions {
  readonly go: (scene: CloudSceneName) => void;
  readonly setUp: (otherServer: string | undefined) => void;
  readonly stop: () => void;
}

const STEP_TEXT = {
  connecting: "zotlit-pane-sync-connecting",
  finishing: "zotlit-pane-sync-finishing",
  verifying: "zotlit-pane-sync-verifying",
} as const;

function SignedOut({
  setUp,
  otherServer,
}: CloudActions & { otherServer: string | undefined }) {
  return (
    <>
      <p {...t("zotlit-pane-sync-intro")} />
      <p class={muted} {...t("zotlit-pane-sync-conditions")} />
      <div class={row}>
        <Button
          autofocus
          label="zotlit-pane-sync-setup"
          onClick={() => setUp(otherServer)}
        />
        <Button label="zotlit-pane-sync-plans" />
      </div>
    </>
  );
}

function CodeText({ userCode }: { userCode: string }) {
  return (
    <>
      <p {...t("zotlit-pane-sync-code-intro")} />
      <p class="zt:my-1 zt:text-xl zt:font-semibold zt:tracking-[0.08em] zt:select-text">
        {userCode}
      </p>
      <p class={muted} {...t("zotlit-pane-sync-code-wait")} />
    </>
  );
}

function CodeActions({ go }: Pick<CloudActions, "go">) {
  return (
    <div class={row}>
      <Button autofocus label="zotlit-pane-sync-code-open" />
      <Button
        label="zotlit-pane-sync-cancel"
        onClick={() => go("signed-out")}
      />
    </div>
  );
}

const FAILURE_TEXT = {
  offline: "zotlit-pane-sync-failed-offline",
  denied: "zotlit-pane-sync-failed-denied",
  expired: "zotlit-pane-sync-failed-expired",
  "plan-required": "zotlit-pane-sync-failed-plan",
  failed: "zotlit-pane-sync-failed",
} as const;

function FailureText({ reason }: { reason: FailReason }) {
  const { name } = LOGIN;
  if (reason === "mint-unknown")
    return <p {...t("zotlit-pane-sync-failed-unknown", { name })} />;
  if (reason === "not-saved")
    return <p {...t("zotlit-pane-sync-failed-not-saved", { name })} />;
  return <p {...t(FAILURE_TEXT[reason])} />;
}

function FailureActions({ reason, go }: CloudActions & { reason: FailReason }) {
  const account = reason === "mint-unknown" || reason === "not-saved";
  return (
    <div class={row}>
      {account && <Button autofocus label="zotlit-pane-sync-account" />}
      {reason === "plan-required" && (
        <Button autofocus label="zotlit-pane-sync-plans" />
      )}
      <Button
        autofocus={!account && reason !== "plan-required"}
        label={
          reason === "mint-unknown"
            ? "zotlit-pane-sync-checked"
            : "zotlit-pane-sync-try-again"
        }
        onClick={() => go("code")}
      />
    </div>
  );
}

function UsageNote({ usage }: { usage: StorageUsage }) {
  if (usage._tag === "Locked")
    return (
      <Notice tone="error">
        <p {...t("zotlit-pane-sync-locked")} />
      </Notice>
    );
  if (usage._tag === "NoPlan")
    return (
      <Notice tone="error">
        <p {...t("zotlit-pane-sync-no-plan")} />
      </Notice>
    );
  if (usage._tag !== "Open") return null;
  const { room, left } = storageUsageWords(usage.usedBytes, usage.quotaBytes);
  if (room === "space") return null;
  return (
    <Notice tone={room === "full" ? "error" : "warning"}>
      {room === "full" ? (
        <p {...t("zotlit-pane-sync-full")} />
      ) : (
        <p {...t("zotlit-pane-sync-near", { left })} />
      )}
      <p class={muted} {...t("zotlit-pane-sync-free-space")} />
    </Notice>
  );
}

function UsageText({ usage }: { usage: StorageUsage }) {
  if (usage._tag === "Reading")
    return <p class={muted} {...t("zotlit-pane-sync-usage-reading")} />;
  if (!("usedBytes" in usage))
    return <p {...t("zotlit-pane-sync-usage-failed")} />;
  const { used, limit } = storageUsageWords(usage.usedBytes, usage.quotaBytes);
  return (
    <p
      class="zt:tabular-nums"
      {...t("zotlit-pane-sync-usage", { used, limit })}
    />
  );
}

function CopyRow({
  id,
  label,
  value,
  secret,
  startShown,
}: {
  id: "url" | "username" | "password";
  label: `zotlit-pane-phone-${"url" | "username" | "password"}`;
  value: string;
  secret?: boolean;
  startShown?: boolean;
}) {
  const [shown, setShown] = useState(!secret || startShown === true);
  const [copied, setCopied] = useState(false);
  const field = `zotlit-phone-${id}`;
  const input = {
    id: field,
    // The Show button takes the place of the eye of Gecko, which the keyboard cannot reach.
    class: "zt:[appearance:textfield]",
    readOnly: true,
    value,
    "aria-describedby": id === "url" ? "zotlit-phone-url-note" : undefined,
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <label id={`${field}-label`} for={field} {...t(label)} />
      {shown ? (
        <input type="text" {...input} />
      ) : (
        <input type="password" {...input} />
      )}
      <div class="zt:flex zt:gap-2">
        <Button
          id={`${field}-copy`}
          describedBy={`${field}-label`}
          label={copied ? "zotlit-pane-phone-copied" : "zotlit-pane-phone-copy"}
          onClick={() => setCopied(true)}
        />
        <span class="zt:sr-only">
          <Live role="status">
            {copied && <span {...t("zotlit-pane-phone-copied")} />}
          </Live>
        </span>
        {secret && (
          <Button
            id={`${field}-show`}
            describedBy={`${field}-label`}
            label={shown ? "zotlit-pane-phone-hide" : "zotlit-pane-phone-show"}
            onClick={() => setShown(!shown)}
          />
        )}
      </div>
    </>
  );
}

function PhoneSetup({ justMade }: { justMade: boolean }) {
  return (
    <details open={justMade} class="zt:w-full">
      <summary class={`zt:w-fit ${focusRing}`} {...t("zotlit-pane-phone")} />
      <div class="zt:ms-4 zt:mt-2 zt:flex zt:flex-col zt:gap-2">
        <p {...t("zotlit-pane-phone-steps")} />
        <div class="zt:grid zt:grid-cols-[max-content_15.5rem_minmax(0,1fr)] zt:items-center zt:gap-x-1 zt:gap-y-2">
          <CopyRow
            id="url"
            label="zotlit-pane-phone-url"
            value={LOGIN.address}
          />
          <p
            id="zotlit-phone-url-note"
            class={`${muted} zt:col-span-2 zt:col-start-2 zt:ms-0.75`}
            {...t("zotlit-pane-phone-url-note", { scheme: LOGIN.scheme })}
          />
          <CopyRow
            id="username"
            label="zotlit-pane-phone-username"
            value={LOGIN.username}
          />
          <CopyRow
            id="password"
            label="zotlit-pane-phone-password"
            value={LOGIN.password}
            secret
            startShown={justMade}
          />
        </div>
        <p class={muted} {...t("zotlit-pane-phone-limit")} />
      </div>
    </details>
  );
}

function Storage({
  usage,
  go,
}: Pick<CloudActions, "go"> & { usage: StorageUsage }) {
  const needsPlan = usage._tag === "NoPlan" || usage._tag === "Locked";
  const files = <Button autofocus label="zotlit-pane-sync-files" />;
  return (
    <>
      {!needsPlan && <p {...t("zotlit-pane-sync-on")} />}
      <div class={row}>
        <Live role="status">
          {needsPlan ? (
            <UsageNote usage={usage} />
          ) : (
            <UsageText usage={usage} />
          )}
        </Live>
        {usage._tag === "Failed" && (
          <Button
            autofocus
            label="zotlit-pane-sync-try-again"
            onClick={() => go("in-use")}
          />
        )}
        {!needsPlan && usage._tag !== "Failed" && files}
      </div>
      <Live role="status">{!needsPlan && <UsageNote usage={usage} />}</Live>
      {needsPlan && (
        <div class={row}>
          <Button autofocus label="zotlit-pane-sync-plans" />
          {usage._tag === "Locked" && files}
        </div>
      )}
    </>
  );
}

export function CloudSection({
  scene,
  ...actions
}: CloudActions & { scene: CloudScene }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const movedRef = useRef(false);
  const go: CloudActions["go"] = (next) => {
    movedRef.current = true;
    actions.go(next);
  };
  const setUp: CloudActions["setUp"] = (otherServer) => {
    movedRef.current = true;
    actions.setUp(otherServer);
  };
  // The button that the user selected goes away with its state, so the focus goes to the first button of the next one.
  useLayoutEffect(() => {
    if (!movedRef.current) return;
    movedRef.current = false;
    boxRef.current?.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, [scene]);
  return (
    <Section id="zotlit-sync" title="zotlit-pane-sync-section">
      <div ref={boxRef} class="zt:flex zt:flex-col zt:items-start zt:gap-2">
        {scene._tag === "SignedOut" && (
          <SignedOut
            {...actions}
            go={go}
            setUp={setUp}
            otherServer={scene.otherServer}
          />
        )}
        <Live role="status">
          {scene._tag === "Busy" && <p {...t(STEP_TEXT[scene.step])} />}
          {scene._tag === "Code" && <CodeText userCode={scene.userCode} />}
        </Live>
        {scene._tag === "Code" && <CodeActions go={go} />}
        {scene._tag === "Busy" && scene.step === "connecting" && (
          <Button
            autofocus
            label="zotlit-pane-sync-cancel"
            onClick={() => go("signed-out")}
          />
        )}
        <Live role="alert">
          {scene._tag === "Failed" && (
            <Notice tone="error">
              <FailureText reason={scene.reason} />
            </Notice>
          )}
        </Live>
        {scene._tag === "Failed" && (
          <FailureActions {...actions} go={go} reason={scene.reason} />
        )}
        {scene._tag === "InUse" && (
          <>
            <Storage usage={scene.usage} go={go} />
            {scene.usage._tag !== "NoPlan" && (
              <PhoneSetup justMade={scene.justMade} />
            )}
            <Button label="zotlit-pane-sync-stop" onClick={actions.stop} />
          </>
        )}
      </div>
    </Section>
  );
}

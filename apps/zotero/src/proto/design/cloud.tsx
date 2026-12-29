// PROTOTYPE. The states of file sync with ZotLit Cloud.
import type { FailReason } from "#cloud/device-flow.ts";
import type { StorageUsage } from "#cloud/storage-usage.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import type { ComponentChildren } from "preact";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "preact/hooks";

import { storageUsageWords } from "@zotlit/shared/storage-usage";

import type { IconName } from "./icons.tsx";
import { Icon } from "./icons.tsx";
import {
  Button,
  buttons,
  Fact,
  facts,
  focusRing,
  Group,
  LayoutContext,
  Live,
  Meter,
  muted,
  Row,
  Section,
  StatusRow,
  t,
} from "./parts.tsx";
import type { CloudScene, CloudSceneName } from "./scenes.ts";
import { LOGIN } from "./scenes.ts";

export interface CloudActions {
  readonly go: (scene: CloudSceneName) => void;
  readonly setUp: (otherServer: string | undefined) => void;
  readonly stop: () => void;
}

type Go = Pick<CloudActions, "go">;

const strong = "zt:font-semibold";

function Place({
  icon,
  name,
  note,
}: {
  icon: IconName;
  name: FluentMessageId;
  note?: FluentMessageId;
}) {
  return (
    <li class="zt:flex zt:min-w-0 zt:flex-1 zt:flex-col zt:items-center zt:text-center">
      <Icon name={icon} class="zt:mb-1.5 zt:size-8 zt:text-meter" />
      <span class={strong} {...t(name as "zotlit-pane-sync-setup")} />
      {note && <span class={muted} {...t(note as "zotlit-pane-sync-setup")} />}
    </li>
  );
}

const link = (
  <li aria-hidden="true" class="zt:mt-1 zt:shrink-0">
    <Icon name="both" class={`zt:size-6 ${muted}`} />
  </li>
);

const NEEDS = [
  ["account", "zotlit-pane-sync-needs"],
  ["swap", "zotlit-pane-sync-replaces"],
  ["group", "zotlit-pane-sync-groups"],
] as const;

function SignedOut({
  setUp,
  otherServer,
}: Pick<CloudActions, "setUp"> & { otherServer: string | undefined }) {
  return (
    <Group>
      <ul class="zt:flex zt:items-start zt:gap-2 zt:px-3 zt:py-4">
        <Place
          icon="computer"
          name="zotlit-pane-sync-library"
          note="zotlit-pane-sync-library-note"
        />
        {link}
        <Place icon="cloud" name="zotlit-pane-sync-cloud" />
        {link}
        <Place
          icon="phone"
          name="zotlit-pane-sync-phone"
          note="zotlit-pane-sync-phone-note"
        />
      </ul>
      <div class="zt:flex zt:flex-col zt:gap-1 zt:py-1">
        {NEEDS.map(([icon, text]) => (
          <Row
            key={icon}
            dense
            lead={<Icon name={icon} class={`zt:size-4 ${muted}`} />}
          >
            <p {...t(text)} />
          </Row>
        ))}
        <Row dense>
          <div class={`zt:my-1.5 ${buttons}`}>
            <Button
              autofocus
              label="zotlit-pane-sync-setup"
              onClick={() => setUp(otherServer)}
            />
            <Button label="zotlit-pane-sync-plans" />
          </div>
        </Row>
      </div>
    </Group>
  );
}

const STEPS = ["code", "finishing", "verifying"] as const;

const STEP_TEXT = {
  connecting: "zotlit-pane-sync-connecting",
  code: "zotlit-pane-sync-code-intro",
  finishing: "zotlit-pane-sync-finishing",
  verifying: "zotlit-pane-sync-verifying",
} as const;

/** The setup as three segments, in the place where the storage meter comes. The title says the same in words. */
function Steps({ step }: { step: keyof typeof STEP_TEXT }) {
  const at = STEPS.indexOf(step === "connecting" ? "code" : step);
  return (
    <div aria-hidden="true" class="zt:flex zt:gap-1">
      {STEPS.map((name, i) => (
        <span
          key={name}
          class={`zt:h-1.5 zt:flex-1 zt:rounded-full ${i <= at ? "zt:bg-meter" : "zt:bg-track"}`}
        />
      ))}
    </div>
  );
}

function SettingUp({
  go,
  scene,
}: Go & { scene: Extract<CloudScene, { _tag: "Busy" | "Code" }> }) {
  const step = scene._tag === "Code" ? "code" : scene.step;
  const cancel = (
    <Button
      autofocus={step === "connecting"}
      label="zotlit-pane-sync-cancel"
      onClick={() => go("signed-out")}
    />
  );
  return (
    <StatusRow
      tone="busy"
      trail={step === "connecting" && cancel}
      below={
        <>
          <Steps step={step} />
          {scene._tag === "Code" && (
            <>
              <div class="zt:flex zt:flex-wrap zt:items-center zt:gap-x-3">
                <span class="zt:font-mono zt:text-xl zt:font-semibold zt:tracking-[0.06em] zt:select-text">
                  {scene.userCode}
                </span>
                <span {...t("zotlit-pane-sync-code-check")} />
              </div>
              <div class={buttons}>
                <Button autofocus label="zotlit-pane-sync-code-open" />
                {cancel}
              </div>
            </>
          )}
        </>
      }
    >
      <p class={strong} {...t(STEP_TEXT[step])} />
    </StatusRow>
  );
}

const FAILURE_TEXT = {
  offline: "zotlit-pane-sync-failed-offline",
  denied: "zotlit-pane-sync-failed-denied",
  expired: "zotlit-pane-sync-failed-expired",
  "plan-required": "zotlit-pane-sync-failed-plan",
  "mint-unknown": "zotlit-pane-sync-failed-unknown",
  "not-saved": "zotlit-pane-sync-failed-not-saved",
  failed: "zotlit-pane-sync-failed",
} as const satisfies Record<FailReason, FluentMessageId>;

const UNCHANGED: readonly FailReason[] = [
  "denied",
  "plan-required",
  "mint-unknown",
  "not-saved",
];

const RETRY = {
  expired: "zotlit-pane-sync-new-code",
  "mint-unknown": "zotlit-pane-sync-checked",
} as const;

function Failure({ reason, go }: Go & { reason: FailReason }) {
  const { name } = LOGIN;
  const account = reason === "mint-unknown" || reason === "not-saved";
  const plan = reason === "plan-required";
  const retry = (
    <Button
      autofocus={!account && !plan}
      label={
        reason in RETRY
          ? RETRY[reason as keyof typeof RETRY]
          : "zotlit-pane-sync-try-again"
      }
      onClick={() => go("code")}
    />
  );
  return (
    <StatusRow
      tone="error"
      trail={!account && !plan && retry}
      below={
        (account || plan) && (
          <div class={buttons}>
            <Button
              autofocus
              label={
                account ? "zotlit-pane-sync-account" : "zotlit-pane-sync-plans"
              }
            />
            {retry}
          </div>
        )
      }
    >
      <p class={strong} {...t(FAILURE_TEXT[reason])} />
      {reason === "offline" && (
        <p {...t("zotlit-pane-sync-failed-offline-fix")} />
      )}
      {reason === "mint-unknown" && (
        <p {...t("zotlit-pane-sync-failed-unknown-fix", { name })} />
      )}
      {reason === "not-saved" && (
        <p {...t("zotlit-pane-sync-failed-not-saved-fix", { name })} />
      )}
      {UNCHANGED.includes(reason) && (
        <p class={muted} {...t("zotlit-pane-sync-unchanged")} />
      )}
    </StatusRow>
  );
}

/** ZotLit Cloud takes no larger file, so more room than this limits nothing. */
const LARGEST_FILE = 200e6;

const USED = "zotlit-sync-used";

function Used({
  usage,
  fill,
}: {
  usage: Extract<StorageUsage, { usedBytes: number }>;
  fill: "ok" | "warning" | "error" | "off";
}) {
  const { used, limit } = storageUsageWords(usage.usedBytes, usage.quotaBytes);
  return (
    <div class="zt:flex zt:flex-col zt:gap-1.5">
      <Meter
        value={usage.usedBytes}
        max={usage.quotaBytes}
        fill={fill}
        labelledBy={USED}
      />
      <p
        id={USED}
        class={`zt:tabular-nums ${muted}`}
        {...t("zotlit-pane-sync-usage", { used, limit })}
      />
    </div>
  );
}

const ROOM = {
  space: { tone: "ok", title: "zotlit-pane-sync-on" },
  near: { tone: "warning", title: "zotlit-pane-sync-near-title" },
  full: { tone: "error", title: "zotlit-pane-sync-full-title" },
} as const;

function Storage({ usage, go }: Go & { usage: StorageUsage }) {
  const files = <Button autofocus label="zotlit-pane-sync-files" />;
  const plans = <Button autofocus label="zotlit-pane-sync-plans" />;
  switch (usage._tag) {
    case "NoPlan":
      return (
        <StatusRow tone="error" trail={plans}>
          <p class={strong} {...t("zotlit-pane-sync-no-plan-title")} />
          <p {...t("zotlit-pane-sync-no-plan")} />
        </StatusRow>
      );
    case "Locked":
      return (
        <StatusRow
          tone="error"
          trail={
            <div class={buttons}>
              {plans}
              {files}
            </div>
          }
          below={
            <>
              <Used usage={usage} fill="off" />
              <ul class={facts}>
                <Fact icon="cross">
                  <span {...t("zotlit-pane-sync-no-upload")} />
                </Fact>
                <Fact icon="down">
                  <span {...t("zotlit-pane-sync-locked-download")} />
                </Fact>
                <Fact icon="trash">
                  <span {...t("zotlit-pane-sync-locked-delete")} />
                </Fact>
              </ul>
            </>
          }
        >
          <p class={strong} {...t("zotlit-pane-sync-locked-title")} />
        </StatusRow>
      );
    case "Reading":
      return (
        <StatusRow
          tone="ok"
          trail={files}
          below={
            <div class="zt:flex zt:flex-col zt:gap-1.5">
              <div
                aria-hidden="true"
                class="zt:h-1.5 zt:rounded-full zt:bg-track"
              />
              <p class={muted} {...t("zotlit-pane-sync-usage-reading")} />
            </div>
          }
        >
          <p class={strong} {...t("zotlit-pane-sync-on")} />
        </StatusRow>
      );
    case "Failed":
      return (
        <StatusRow
          tone="ok"
          trail={files}
          below={
            <div class="zt:flex zt:items-center zt:gap-2">
              <Icon name="warning" class="zt:size-4 zt:text-warning" />
              <p {...t("zotlit-pane-sync-usage-failed")} />
              <Button
                autofocus
                label="zotlit-pane-sync-try-again"
                onClick={() => go("in-use")}
              />
            </div>
          }
        >
          <p class={strong} {...t("zotlit-pane-sync-on")} />
        </StatusRow>
      );
    case "Open": {
      const { room, left } = storageUsageWords(
        usage.usedBytes,
        usage.quotaBytes,
      );
      const { tone, title } = ROOM[room];
      const leftBytes = usage.quotaBytes - usage.usedBytes;
      return (
        <StatusRow
          tone={tone}
          trail={files}
          below={
            <>
              <Used usage={usage} fill={tone} />
              {room !== "space" && (
                <ul class={facts}>
                  {room === "full" ? (
                    <>
                      <Fact icon="cross">
                        <span {...t("zotlit-pane-sync-no-upload")} />
                      </Fact>
                      <Fact icon="tick">
                        <span {...t("zotlit-pane-sync-full-stay")} />
                      </Fact>
                    </>
                  ) : (
                    leftBytes < LARGEST_FILE && (
                      <Fact icon="cross">
                        <span {...t("zotlit-pane-sync-near", { left })} />
                      </Fact>
                    )
                  )}
                  <Fact icon="trash">
                    <span {...t("zotlit-pane-sync-free-space")} />
                  </Fact>
                </ul>
              )}
            </>
          }
        >
          <p class={strong} {...t(title)} />
        </StatusRow>
      );
    }
  }
}

function PhoneValue({
  id,
  label,
  children,
}: {
  id: "url" | "username" | "password";
  label: `zotlit-pane-phone-${"url" | "username" | "password"}`;
  children: ComponentChildren;
}) {
  const [copied, setCopied] = useState(false);
  const labelId = `zotlit-phone-${id}-label`;
  const copyId = `zotlit-phone-${id}-copy`;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <dt id={labelId} class={muted} {...t(label)} />
      <dd
        data-value
        class="zt:min-w-0 zt:font-mono zt:text-md zt:break-words zt:select-text"
      >
        {children}
      </dd>
      <dd class="zt:flex zt:items-center">
        <button
          id={copyId}
          type="button"
          class={`zt-button zt:flex zt:h-6 zt:w-8 zt:items-center zt:justify-center zt:p-0 ${focusRing}`}
          onClick={() => setCopied(true)}
          {...t(`zotlit-pane-phone-copy-${id}`)}
        >
          <Icon
            name={copied ? "checkmark" : "copy"}
            class={`zt:size-3.5 ${copied ? "zt:text-success" : ""}`}
          />
        </button>
        <span class="zt:sr-only">
          <Live>{copied && <span {...t("zotlit-pane-phone-copied")} />}</Live>
        </span>
      </dd>
    </>
  );
}

function Step({
  number,
  children,
}: {
  number: number;
  children: ComponentChildren;
}) {
  return (
    <li class="zt:grid zt:grid-cols-[20px_minmax(0,1fr)] zt:gap-x-2.5">
      <span
        aria-hidden="true"
        class="zt:flex zt:size-5 zt:items-center zt:justify-center zt:rounded-full zt:border zt:border-current zt:text-sm zt:font-semibold zt:text-meter"
      >
        {number}
      </span>
      <div class="zt:min-w-0 zt:pt-px">{children}</div>
    </li>
  );
}

function PhoneSetup({ justMade }: { justMade: boolean }) {
  return (
    <details open={justMade} class="zt:group">
      <summary class={`zt:list-none zt:-outline-offset-2! ${focusRing}`}>
        <Row
          lead={<Icon name="phone" class={`zt:size-5 ${muted}`} />}
          trail={
            <Icon
              name="chevron"
              class={`zt:size-4 zt:-rotate-90 zt:group-open:rotate-0 ${muted}`}
            />
          }
        >
          <span {...t("zotlit-pane-phone")} />
        </Row>
      </summary>
      <ol
        class={`zt:flex zt:flex-col zt:gap-3 zt:pt-1 ${useContext(LayoutContext) === "card" ? "zt:px-3 zt:pb-3" : ""}`}
      >
        <Step number={1}>
          <p {...t("zotlit-pane-phone-path")} />
        </Step>
        <Step number={2}>
          <dl class="zt:-mt-0.75 zt:grid zt:grid-cols-[max-content_minmax(0,1fr)_auto] zt:items-center zt:gap-x-4 zt:gap-y-1.5">
            <PhoneValue id="url" label="zotlit-pane-phone-url">
              <span class={muted}>{LOGIN.scheme}</span>
              <span class={strong}>{LOGIN.address}</span>
              <span class={muted}>{LOGIN.path}</span>
            </PhoneValue>
            <PhoneValue id="username" label="zotlit-pane-phone-username">
              <span class={strong}>{LOGIN.username}</span>
            </PhoneValue>
            <PhoneValue id="password" label="zotlit-pane-phone-password">
              <span class={strong}>{LOGIN.password}</span>
            </PhoneValue>
          </dl>
        </Step>
        <Step number={3}>
          <p {...t("zotlit-pane-phone-verify")} />
          <p
            class={`zt:mt-3 zt:text-sm ${muted}`}
            {...t("zotlit-pane-phone-limit")}
          />
        </Step>
      </ol>
    </details>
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
      <div ref={boxRef} class="zt:flex zt:flex-col">
        {scene._tag === "SignedOut" ? (
          <SignedOut setUp={setUp} otherServer={scene.otherServer} />
        ) : (
          <Group>
            {(scene._tag === "Busy" || scene._tag === "Code") && (
              <SettingUp go={go} scene={scene} />
            )}
            {scene._tag === "Failed" && (
              <Failure go={go} reason={scene.reason} />
            )}
            {scene._tag === "InUse" && <Storage usage={scene.usage} go={go} />}
            {scene._tag === "InUse" && scene.usage._tag !== "NoPlan" && (
              <PhoneSetup justMade={scene.justMade} />
            )}
          </Group>
        )}
        {scene._tag === "InUse" && (
          <div class="zt:mt-4 zt:self-end">
            <Button label="zotlit-pane-sync-stop" onClick={actions.stop} />
          </div>
        )}
      </div>
    </Section>
  );
}

import type {
  ActionView,
  CloudAction,
  CloudView,
  StatusView,
  StorageView,
} from "#cloud/pane-view.ts";
import type { PhoneValue } from "#cloud/phone-values.ts";
import type { FluentMessage } from "#lib/l10n.ts";
import type { IconName } from "#prefs/ui/icon.tsx";
import type { Place } from "#prefs/ui/route.tsx";
import { useRef } from "preact/hooks";

import { Button } from "#prefs/ui/button.tsx";
import { Card } from "#prefs/ui/card.tsx";
import { CopyItem, CopyList } from "#prefs/ui/copy-list.tsx";
import { DisclosureRow } from "#prefs/ui/disclosure-row.tsx";
import { FactList } from "#prefs/ui/fact-list.tsx";
import { fluent } from "#prefs/ui/fluent.ts";
import { Icon } from "#prefs/ui/icon.tsx";
import { EmptyMeter, Meter } from "#prefs/ui/meter.tsx";
import { NumberedStep, NumberedSteps } from "#prefs/ui/numbered-steps.tsx";
import { ProgressSteps } from "#prefs/ui/progress-steps.tsx";
import { Route } from "#prefs/ui/route.tsx";
import { Row, StatusRow } from "#prefs/ui/row.tsx";
import { Section } from "#prefs/ui/section.tsx";
import { useKeptFocus } from "#prefs/ui/use-kept-focus.ts";

export interface CloudActions {
  readonly act: (action: CloudAction) => void;
  readonly copy: (value: string) => void;
  readonly showPassword: (show: boolean) => void;
}

type Act = CloudActions["act"];

function Actions({
  actions = [],
  act,
}: {
  actions: readonly ActionView[] | undefined;
  act: Act;
}) {
  return actions.length === 0 ? null : (
    <div className="zt:flex zt:flex-wrap zt:items-center zt:gap-2">
      {actions.map(({ action, label }) => (
        <Button key={action} label={label} onClick={() => act(action)} />
      ))}
    </div>
  );
}

const PLACES: readonly Place[] = [
  {
    icon: "computer",
    name: { id: "zotlit-pane-sync-library" },
    note: { id: "zotlit-pane-sync-library-note" },
  },
  { icon: "cloud", name: { id: "zotlit-pane-sync-cloud" } },
  {
    icon: "phone",
    name: { id: "zotlit-pane-sync-phone" },
    note: { id: "zotlit-pane-sync-phone-note" },
  },
];

const CONDITIONS: readonly (readonly [IconName, FluentMessage])[] = [
  ["account", { id: "zotlit-pane-sync-needs" }],
  ["swap", { id: "zotlit-pane-sync-replaces" }],
  ["group", { id: "zotlit-pane-sync-groups" }],
];

function SignedOut({ act }: { act: Act }) {
  return (
    <>
      <Route places={PLACES} />
      <div className="zt:flex zt:flex-col zt:gap-1 zt:py-1">
        {CONDITIONS.map(([icon, text]) => (
          <Row
            key={icon}
            dense
            lead={
              <span className="zt:text-muted-foreground">
                <Icon name={icon} />
              </span>
            }
          >
            <p {...fluent(text)} />
          </Row>
        ))}
        <Row dense>
          <div className="zt:my-1.5 zt:flex zt:flex-wrap zt:gap-2">
            <Button
              variant="cta"
              label={{ id: "zotlit-pane-sync-setup" }}
              onClick={() => act("set-up")}
            />
            <Button
              label={{ id: "zotlit-pane-sync-plans" }}
              onClick={() => act("plans")}
            />
          </div>
        </Row>
      </div>
    </>
  );
}

const USED = "zotlit-sync-used";

function Storage({ storage, act }: { storage: StorageView; act: Act }) {
  switch (storage._tag) {
    case "Reading":
      return (
        <>
          <EmptyMeter />
          <p
            className="zt:text-muted-foreground"
            {...fluent({ id: "zotlit-pane-sync-usage-reading" })}
          />
        </>
      );
    case "Failed":
      return (
        <div className="zt:flex zt:items-center zt:gap-2">
          <span className="zt:text-warning">
            <Icon name="warning" />
          </span>
          <p {...fluent({ id: "zotlit-pane-sync-usage-failed" })} />
          <Actions actions={[storage.retry]} act={act} />
        </div>
      );
    case "Used":
      return (
        <>
          <Meter
            value={storage.usedBytes}
            max={storage.quotaBytes}
            tone={storage.tone}
            labelledBy={USED}
          />
          <p
            id={USED}
            // Lets the search of Zotero's settings find "storage", which this line does not say.
            data-search-strings="zotlit-pane-sync-replaces"
            className="zt:text-muted-foreground zt:tabular-nums"
            {...fluent(storage.text)}
          />
          {storage.facts.length > 0 && <FactList facts={storage.facts} />}
        </>
      );
  }
}

function Status({ status, act }: { status: StatusView; act: Act }) {
  const { step, userCode, storage, below } = status;
  return (
    <StatusRow
      tone={status.tone}
      trail={<Actions actions={status.trail} act={act} />}
      below={
        (step ?? storage ?? below) !== undefined && (
          <>
            {step !== undefined && <ProgressSteps at={step} of={3} />}
            {userCode && (
              <div className="zt:flex zt:flex-wrap zt:items-center zt:gap-x-3">
                <span className="zt:font-mono zt:text-xl zt:font-semibold zt:tracking-wider zt:select-text">
                  {userCode}
                </span>
                <span {...fluent({ id: "zotlit-pane-sync-code-check" })} />
              </div>
            )}
            {storage && <Storage storage={storage} act={act} />}
            <Actions actions={below} act={act} />
          </>
        )
      }
    >
      <p className="zt:font-semibold" {...fluent(status.title)} />
      {status.note && <p {...fluent(status.note)} />}
      {status.fileSyncUnchanged && (
        <p
          className="zt:text-muted-foreground"
          {...fluent({ id: "zotlit-pane-sync-unchanged" })}
        />
      )}
    </StatusRow>
  );
}

function PhoneSetup({
  values,
  initiallyOpen,
  actions: { copy, showPassword },
}: {
  values: readonly PhoneValue[];
  initiallyOpen: boolean;
  actions: CloudActions;
}) {
  return (
    <DisclosureRow
      icon="phone"
      label={{ id: "zotlit-pane-phone" }}
      initiallyOpen={initiallyOpen}
      onToggle={showPassword}
    >
      <NumberedSteps>
        <NumberedStep number={1}>
          <p {...fluent({ id: "zotlit-pane-phone-path" })} />
        </NumberedStep>
        <NumberedStep number={2}>
          <CopyList>
            {values.map(({ id, ...value }) => (
              <CopyItem
                key={id}
                {...value}
                copiedLabel={{ id: "zotlit-pane-phone-copied" }}
                onCopy={copy}
              />
            ))}
          </CopyList>
        </NumberedStep>
        <NumberedStep number={3}>
          <p {...fluent({ id: "zotlit-pane-phone-verify" })} />
          <p
            className="zt:mt-3 zt:text-sm zt:text-muted-foreground"
            {...fluent({ id: "zotlit-pane-phone-limit" })}
          />
        </NumberedStep>
      </NumberedSteps>
    </DisclosureRow>
  );
}

export function CloudSection({
  view,
  phoneValues,
  actions,
}: {
  view: CloudView;
  phoneValues: readonly PhoneValue[];
  actions: CloudActions;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  useKeptFocus(boxRef);
  const { act } = actions;
  const phoneSetup = view._tag === "InUse" ? view.phoneSetup : "none";
  return (
    <Section id="zotlit-sync" title={{ id: "zotlit-pane-sync-section" }}>
      <div ref={boxRef} className="zt:flex zt:flex-col">
        <Card>
          {view._tag === "SignedOut" ? (
            <SignedOut act={act} />
          ) : (
            <Status status={view.status} act={act} />
          )}
          {phoneSetup !== "none" && (
            <PhoneSetup
              values={phoneValues}
              initiallyOpen={phoneSetup === "open"}
              actions={actions}
            />
          )}
        </Card>
        {view._tag === "InUse" && (
          <div className="zt:mt-4 zt:self-end">
            <Button
              variant="warning"
              label={{ id: "zotlit-pane-sync-stop" }}
              onClick={() => act("stop")}
            />
          </div>
        )}
      </div>
    </Section>
  );
}

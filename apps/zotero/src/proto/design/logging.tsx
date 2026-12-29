// PROTOTYPE. The level of the error console. "trace" and "fatal" select nothing that "debug" and "error" do not.
import { muted, field, Section, t } from "./parts.tsx";

const LEVELS = ["error", "warning", "info", "debug"] as const;

export function LoggingSection() {
  return (
    <Section id="zotlit-logging" title="zotlit-pane-logging-section">
      <div class={field}>
        <label for="zotlit-log-level" {...t("zotlit-pane-logging-level")} />
        <select
          id="zotlit-log-level"
          class="zt-select"
          aria-describedby="zotlit-log-note"
          data-search-strings={LEVELS.map(
            (level) => `zotlit-pane-logging-${level}`,
          ).join()}
          defaultValue="warning"
        >
          {LEVELS.map((level) => (
            <option
              key={level}
              value={level}
              selected={level === "warning"}
              {...t(`zotlit-pane-logging-${level}`)}
            />
          ))}
        </select>
      </div>
      <p
        id="zotlit-log-note"
        class={muted}
        {...t("zotlit-pane-logging-note")}
      />
    </Section>
  );
}

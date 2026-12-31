/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { JSX } from "preact";

/** The markup of Obsidian's ToggleComponent. A press reaches its input only through a label around it. */
export function Toggle(props: {
  readonly labelledBy: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
}): JSX.Element {
  const { labelledBy, value, onChange } = props;
  return (
    <div
      role="switch"
      tabIndex={0}
      aria-labelledby={labelledBy}
      aria-checked={value}
      className={cx("checkbox-container", value && "is-enabled")}
      onKeyDown={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        onChange(!value);
      }}
    >
      <input
        type="checkbox"
        tabIndex={-1}
        aria-hidden="true"
        onChange={() => onChange(!value)}
      />
    </div>
  );
}

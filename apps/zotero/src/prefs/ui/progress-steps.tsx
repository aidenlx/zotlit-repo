import { cva } from "class-variance-authority";

const segment = cva("zt:h-1.5 zt:flex-1 zt:rounded-full", {
  variants: { filled: { true: "zt:bg-meter", false: "zt:bg-meter-track" } },
});

/** Hidden from screen readers: put text that tells the step beside it. */
export function ProgressSteps({ at, of }: { at: number; of: number }) {
  return (
    <div aria-hidden="true" className="zt:flex zt:gap-1">
      {Array.from({ length: of }, (_, index) => (
        <span key={index} className={segment({ filled: index < at })} />
      ))}
    </div>
  );
}

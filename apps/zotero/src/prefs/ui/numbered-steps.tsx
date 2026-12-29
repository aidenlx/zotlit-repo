import type { ComponentChildren } from "preact";

export function NumberedSteps({ children }: { children: ComponentChildren }) {
  return <ol className="zt:flex zt:flex-col zt:gap-3">{children}</ol>;
}

export function NumberedStep({
  number,
  children,
}: {
  number: number;
  children: ComponentChildren;
}) {
  return (
    <li className="zt:grid zt:grid-cols-[20px_minmax(0,1fr)] zt:gap-x-2.5">
      <span
        aria-hidden="true"
        className="zt:flex zt:size-5 zt:items-center zt:justify-center zt:rounded-full zt:border zt:border-current zt:text-sm zt:font-semibold zt:text-meter"
      >
        {number}
      </span>
      <div className="zt:min-w-0 zt:pt-px">{children}</div>
    </li>
  );
}

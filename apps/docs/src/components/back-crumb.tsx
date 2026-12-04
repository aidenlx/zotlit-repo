import type { LinkProps } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";

export function BackCrumb({
  to,
  label,
}: {
  to: LinkProps["to"];
  label: string;
}) {
  return (
    <p className="mt-11.5">
      <Link
        to={to}
        className="inline-flex items-center gap-1.5 label-voice text-xs font-medium text-fd-muted-foreground hover:text-fd-primary"
      >
        <span aria-hidden>←</span> {label}
      </Link>
    </p>
  );
}

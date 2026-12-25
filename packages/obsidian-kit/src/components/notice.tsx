import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { IconName } from "obsidian";
import type { HTMLAttributes, ReactNode, Ref } from "react";

import { Icon } from "#components/obsidian/icon.tsx";
import { cn, lazyClasses } from "#utils.ts";

export const notice = cva("", {
  variants: {
    variant: {
      plain: "",
      callout: "zt:border-s-2 zt:bg-(--background-secondary) zt:px-3 zt:py-2",
      muted: "zt:bg-muted zt:px-3 zt:py-2",
      outline:
        "zt:rounded-(--radius-m) zt:border-(length:--border-width) zt:px-(--size-4-3) zt:py-(--size-4-2)",
    },
    tone: { info: "", warning: "", error: "" },
    size: {
      sm: "zt:text-sm",
      xs: "zt:text-xs zt:leading-normal",
    },
    icon: {
      true: "zt:flex zt:items-start zt:gap-(--size-4-2)",
      false: "",
    },
  },
  compoundVariants: [
    {
      variant: "plain",
      tone: "info",
      className: "zt:text-muted-foreground",
    },
    {
      variant: "plain",
      tone: "warning",
      className: "zt:text-(--text-warning)",
    },
    { variant: "plain", tone: "error", className: "zt:text-(--text-error)" },
    { variant: "callout", tone: "info", className: "zt:border-primary" },
    {
      variant: "callout",
      tone: "warning",
      className: "zt:border-(--text-warning)",
    },
    {
      variant: "callout",
      tone: "error",
      className: "zt:border-(--text-error)",
    },
    { variant: "outline", tone: "info", className: "zt:border-border" },
    {
      variant: "outline",
      tone: "warning",
      className: "zt:border-(--text-warning)",
    },
    {
      variant: "outline",
      tone: "error",
      className: "zt:border-(--background-modifier-error)",
    },
  ],
  defaultVariants: { variant: "plain", tone: "info", size: "sm", icon: false },
});

export const noticeIcon = cva("zt:mt-0.5 zt:shrink-0", {
  variants: {
    tone: {
      info: "zt:text-muted-foreground",
      warning: "zt:text-warning",
      error: "zt:text-(--text-error)",
    },
  },
  defaultVariants: { tone: "info" },
});

export const noticeBody = lazyClasses(() => cn("zt:min-w-0 zt:flex-1"));

type NoticeTone = NonNullable<VariantProps<typeof notice>["tone"]>;

const TONE_ICON: Record<NoticeTone, IconName> = {
  info: "info",
  warning: "triangle-alert",
  error: "circle-alert",
};

export type NoticeAnnounce = "alert" | "status" | "none";

export interface NoticeProps
  extends
    Omit<HTMLAttributes<HTMLDivElement>, "role">,
    Omit<VariantProps<typeof notice>, "icon"> {
  announce?: NoticeAnnounce;
  icon?: IconName | false;
  ref?: Ref<HTMLDivElement>;
  children?: ReactNode;
}

export function noticePresentation({
  tone,
  variant,
  announce,
  icon,
}: Pick<NoticeProps, "tone" | "variant" | "announce" | "icon">) {
  const shown = tone ?? "info";
  const role = announce ?? (shown === "error" ? "alert" : "status");
  return {
    role: role === "none" ? undefined : role,
    glyph: icon ?? (variant === "outline" ? TONE_ICON[shown] : false),
  };
}

export function Notice({
  variant,
  tone,
  size,
  announce,
  icon,
  className,
  ref,
  children,
  ...rest
}: NoticeProps) {
  const { role, glyph } = noticePresentation({ tone, variant, announce, icon });
  return (
    <div
      ref={ref}
      role={role}
      {...rest}
      className={cn(
        notice({ variant, tone, size, icon: glyph !== false }),
        className,
      )}
    >
      {glyph === false ? (
        children
      ) : (
        <>
          <Icon name={glyph} size="s" className={noticeIcon({ tone })} />
          <div className={noticeBody()}>{children}</div>
        </>
      )}
    </div>
  );
}

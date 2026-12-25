import type { IconSize } from "#components/obsidian/icon.tsx";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { IconName } from "obsidian";
import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";

import { ghostButton } from "./ghost-button.tsx";

import { iconButton } from "#components/obsidian/icon-button.tsx";
import { Icon } from "#components/obsidian/icon.tsx";
import { cn, lazyClasses } from "#utils.ts";

export const disclosure = lazyClasses(() =>
  cva("", {
    variants: {
      variant: {
        icon: iconButton(),
        heading: ghostButton()({ variant: "heading" }),
        link: ghostButton()({ variant: "link" }),
      },
    },
    defaultVariants: { variant: "icon" },
  }),
);

export const disclosureChevron = cva("", {
  variants: {
    variant: {
      icon: "",
      heading: "zt:shrink-0 zt:self-center",
      link: "",
    },
    open: { true: "", false: "" },
  },
  compoundVariants: [
    {
      variant: "heading",
      open: true,
      className: "zt:text-(--collapse-icon-color)",
    },
    {
      variant: "heading",
      open: false,
      className: "zt:text-(--collapse-icon-color-collapsed)",
    },
  ],
  defaultVariants: { variant: "icon" },
});

type DisclosureVariant = NonNullable<
  VariantProps<ReturnType<typeof disclosure>>["variant"]
>;

interface ChevronShape {
  size: IconSize | undefined;
  place: "start" | "end";
}

const CHEVRON: Record<DisclosureVariant, ChevronShape> = {
  icon: { size: undefined, place: "start" },
  heading: { size: "xs", place: "start" },
  link: { size: "xs", place: "end" },
};

const CHEVRON_ICON: Record<"open" | "closed", IconName> = {
  open: "chevron-down",
  closed: "chevron-right",
};

export interface DisclosureProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "aria-expanded">,
    VariantProps<ReturnType<typeof disclosure>> {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  size?: IconSize;
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}

export function Disclosure({
  open,
  onOpenChange,
  variant,
  size,
  className,
  onClick,
  ref,
  children,
  ...rest
}: DisclosureProps) {
  const shape = CHEVRON[variant ?? "icon"];
  const chevron = (
    <Icon
      name={CHEVRON_ICON[open ? "open" : "closed"]}
      size={size ?? shape.size}
      className={disclosureChevron({ variant, open }) || undefined}
    />
  );
  return (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      {...rest}
      className={cn(disclosure()({ variant }), className)}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (!event.defaultPrevented) onOpenChange?.(!open);
      }}
    >
      {shape.place === "start" && chevron}
      {children}
      {shape.place === "end" && chevron}
    </button>
  );
}

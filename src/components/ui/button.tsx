import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/components/ui/cn.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "btn-primary text-on-accent border border-transparent enabled:hover:brightness-110 enabled:hover:shadow-[var(--glow)] enabled:active:brightness-95 disabled:border-rule disabled:text-ink-muted",
  secondary:
    "bg-paper text-ink border border-rule enabled:hover:border-control-rule enabled:hover:bg-sunken enabled:active:bg-accent-wash disabled:opacity-60",
  ghost:
    "bg-transparent text-ink border border-transparent enabled:hover:bg-sunken enabled:active:bg-accent-wash disabled:opacity-60",
  danger:
    "bg-paper text-danger border border-danger/60 enabled:hover:border-danger enabled:hover:bg-sunken disabled:opacity-60",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  busy?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = "secondary",
  busy = false,
  icon,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const isDisabled = disabled === true || busy;
  return (
    <button
      type={type}
      className={cn(
        "inline-flex h-8 items-center justify-center gap-2 rounded-[var(--radius-control)] px-3 text-control font-medium transition-[color,background-color,border-color,filter,box-shadow] duration-150 whitespace-nowrap",
        "disabled:cursor-not-allowed",
        VARIANT[variant],
        className,
      )}
      disabled={isDisabled}
      aria-busy={busy || undefined}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

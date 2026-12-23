"use client";

import { Check } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { createContext, useContext, useRef, type ReactNode } from "react";
import { cn } from "@/components/ui/cn.ts";

// Items that open a dialog must wait until the menu has closed and returned focus to its
// button; otherwise the new dialog can see that focus move as "focus left" and close at
// once (seen in WebKit). Such items set `opensDialog`.
const DeferContext = createContext<(action: () => void) => void>((action) => {
  action();
});

export function Menu({
  trigger,
  label,
  children,
}: {
  trigger: ReactNode;
  label: string;
  children: ReactNode;
}) {
  const deferred = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          onCloseAutoFocus={() => {
            const action = deferred.current;
            deferred.current = null;
            // Focus is restored to the trigger right after this event; run the action next.
            if (action) setTimeout(action, 0);
          }}
          aria-label={label}
          align="end"
          sideOffset={6}
          className="z-50 min-w-48 rounded-[var(--radius-panel)] border border-rule bg-paper p-1 shadow-float animate-[float-in_120ms_var(--ease-out)]"
        >
          <DeferContext.Provider
            value={(action) => {
              deferred.current = action;
            }}
          >
            {children}
          </DeferContext.Provider>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MenuItem({
  children,
  onSelect,
  danger = false,
  icon,
  opensDialog = false,
  checked,
}: {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  icon?: ReactNode;
  /** Run `onSelect` only after the menu has closed (for items that open a dialog). */
  opensDialog?: boolean;
  /** A setting that is on or off: shown with a tick and announced as checked. */
  checked?: boolean;
}) {
  const defer = useContext(DeferContext);
  if (checked !== undefined) {
    return (
      <DropdownMenu.CheckboxItem
        checked={checked}
        onSelect={onSelect}
        className="flex cursor-default items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-ink outline-none select-none data-[highlighted]:bg-sunken"
      >
        <span className="inline-flex size-4 items-center justify-center" aria-hidden>
          <DropdownMenu.ItemIndicator>
            <Check size={14} />
          </DropdownMenu.ItemIndicator>
        </span>
        {children}
      </DropdownMenu.CheckboxItem>
    );
  }
  return (
    <DropdownMenu.Item
      onSelect={() => {
        if (opensDialog) defer(onSelect);
        else onSelect();
      }}
      className={cn(
        "flex cursor-default items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 outline-none select-none data-[highlighted]:bg-sunken",
        danger ? "text-danger" : "text-ink",
      )}
    >
      {icon}
      {children}
    </DropdownMenu.Item>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu.Label className="px-2 py-1.5 text-xs text-ink-muted">
      {children}
    </DropdownMenu.Label>
  );
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-rule" />;
}

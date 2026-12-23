"use client";

import { Tabs as RadixTabs } from "radix-ui";
import { useState, type ReactNode } from "react";

export interface TabDef {
  value: string;
  label: string;
  content: ReactNode;
}

export function Tabs({
  tabs,
  defaultValue,
  openOn,
  onChange,
  label,
}: {
  tabs: TabDef[];
  defaultValue?: string;
  /** Switches to a tab from outside: each new `ask` shows `tab` once. */
  openOn?: { tab: string; ask: number };
  /** Told when the author chooses a tab. */
  onChange?: (value: string) => void;
  label: string;
}) {
  const [value, setValue] = useState(openOn?.tab ?? defaultValue ?? tabs[0]?.value ?? "");
  const [answered, setAnswered] = useState(openOn?.ask);
  if (openOn && openOn.ask !== answered) {
    setAnswered(openOn.ask);
    setValue(openOn.tab);
  }
  return (
    <RadixTabs.Root
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    >
      <RadixTabs.List aria-label={label} className="flex flex-wrap gap-x-1 border-b border-rule">
        {tabs.map((tab) => (
          <RadixTabs.Trigger
            key={tab.value}
            value={tab.value}
            className="-mb-px border-b-2 border-transparent px-2 py-2 sm:px-3 text-ink-muted hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink"
          >
            {tab.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map((tab) => (
        <RadixTabs.Content key={tab.value} value={tab.value} className="pt-4">
          {tab.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
}

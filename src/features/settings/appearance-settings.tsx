"use client";

import { RadioGroup } from "radix-ui";
import { SaveIndicator } from "@/components/ui/save-indicator.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { useTheme } from "@/features/theme/theme-provider.tsx";
import { themeSchema, type Theme } from "@/shared/schemas/preferences.ts";

const OPTIONS: { value: Theme; label: string; hint: string }[] = [
  { value: "system", label: "Match system", hint: "Follow your device's light or dark setting." },
  { value: "light", label: "Light", hint: "Warm paper and dark ink." },
  { value: "dark", label: "Dark", hint: "Low-glare surfaces for night writing." },
];

export function AppearanceSettings() {
  const { theme, saveState, setTheme } = useTheme();
  const toast = useToast();
  return (
    <section aria-labelledby="appearance-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="appearance-heading" className="text-base font-semibold">
          Theme
        </h2>
        <SaveIndicator state={saveState} />
      </div>
      <RadioGroup.Root
        aria-labelledby="appearance-heading"
        value={theme}
        onValueChange={(value) => {
          const parsed = themeSchema.safeParse(value);
          if (!parsed.success) return;
          void setTheme(parsed.data).then((problem) => {
            if (problem)
              toast.show({ title: "Theme not saved", description: problem, tone: "danger" });
          });
        }}
        className="grid gap-2 sm:grid-cols-3"
      >
        {OPTIONS.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer gap-3 rounded-[var(--radius-panel)] border border-rule bg-paper p-3 has-[[data-state=checked]]:border-accent has-[[data-state=checked]]:bg-accent-wash"
          >
            <RadioGroup.Item
              value={option.value}
              aria-label={option.label}
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-ink-muted data-[state=checked]:border-accent"
            >
              <RadioGroup.Indicator className="size-2 rounded-full bg-accent" />
            </RadioGroup.Item>
            <span>
              <span className="block font-medium">{option.label}</span>
              <span className="block text-xs text-ink-muted">{option.hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup.Root>
      <p className="text-xs text-ink-muted">
        Saved to your account on this server, so it follows you to other browsers.
      </p>
    </section>
  );
}

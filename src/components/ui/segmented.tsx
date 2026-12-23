"use client";

import { cn } from "./cn.ts";

/** A short either/or choice shown as one joined control. Native radios, so arrow keys work. */
export function Segmented<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset>
      <legend className="font-medium">{legend}</legend>
      <div className="flex h-9 rounded-[var(--radius-control)] border border-rule p-0.5">
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer items-center rounded-[calc(var(--radius-control)-2px)] px-3 whitespace-nowrap transition-colors duration-150",
              "has-focus-visible:outline-2 has-focus-visible:outline-accent",
              value === option.value
                ? "bg-accent-wash font-medium text-ink"
                : "text-ink-muted hover:text-ink",
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === option.value}
              onChange={() => {
                onChange(option.value);
              }}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

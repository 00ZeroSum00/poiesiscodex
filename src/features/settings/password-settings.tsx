"use client";

import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { ApiClientError, apiFetch } from "@/features/api/client.ts";
import { textField } from "@/features/auth/form-data.ts";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/password-policy.ts";
import { passwordChangeSchema } from "@/shared/schemas/password.ts";

type FieldErrors = Partial<Record<"currentPassword" | "newPassword" | "confirm", string>>;

/** Settings → Password and sessions: change the password (P18-02). */
export function PasswordSettings({ onChanged }: { onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const input = {
      currentPassword: textField(form, "currentPassword"),
      newPassword: textField(form, "newPassword"),
    };
    const parsed = passwordChangeSchema.safeParse(input);
    const next: FieldErrors = {};
    for (const issue of parsed.error?.issues ?? []) {
      next[issue.path[0] as keyof FieldErrors] ??= issue.message;
    }
    if (input.newPassword !== textField(form, "confirm")) next.confirm = "Passwords don't match.";
    setErrors(next);
    setFormError(null);
    setSaved(null);
    if (!parsed.success || next.confirm) return;
    setBusy(true);
    try {
      const { signedOut } = await apiFetch<{ signedOut: number }>("/account/password", {
        method: "POST",
        body: parsed.data,
      });
      element.reset();
      setSaved(
        signedOut === 0
          ? "Password changed."
          : `Password changed. ${String(signedOut)} other ${signedOut === 1 ? "browser was" : "browsers were"} signed out.`,
      );
      onChanged();
    } catch (error) {
      if (error instanceof ApiClientError && error.message.startsWith("The current password")) {
        setErrors({ currentPassword: error.message });
      } else {
        setFormError(
          error instanceof ApiClientError
            ? error.message
            : "Couldn't change the password. Try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="password-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="password-heading" className="text-base font-semibold">
          Change password
        </h2>
        <p className="text-ink-muted">
          This browser stays signed in; every other browser is signed out.
        </p>
      </div>
      <form
        onSubmit={(event) => void onSubmit(event)}
        className="flex max-w-sm flex-col gap-4"
        noValidate
      >
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={errors.currentPassword}
        />
        <TextField
          label="New password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. Keep it in a password manager.`}
          error={errors.newPassword}
        />
        <TextField
          label="Confirm new password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          error={errors.confirm}
        />
        {formError ? (
          <p role="alert" className="text-danger">
            {formError}
          </p>
        ) : null}
        {saved ? <p role="status">{saved}</p> : null}
        <div>
          <Button type="submit" variant="primary" busy={busy}>
            Change password
          </Button>
        </div>
      </form>
    </section>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { ApiClientError, apiFetch } from "@/features/api/client.ts";
import { textField } from "@/features/auth/form-data.ts";
import { ResetHelp } from "@/features/auth/reset-help.tsx";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/password-policy.ts";
import { passwordResetSchema } from "@/shared/schemas/password.ts";

type FieldErrors = Partial<Record<"newPassword" | "confirm", string>>;

export function ResetPasswordForm() {
  /** undefined until the link has been read; "" when it carries no token. */
  const [token, setToken] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    // The token stays out of the address bar, history and server logs.
    const fromLink = window.location.hash.slice(1);
    if (fromLink) window.history.replaceState(null, "", window.location.pathname);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the hash exists only in the browser
    setToken((current) => current ?? fromLink);
  }, []);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = textField(form, "newPassword");
    const parsed = passwordResetSchema.safeParse({ token, newPassword });
    const next: FieldErrors = {};
    let linkError: string | null = null;
    for (const issue of parsed.error?.issues ?? []) {
      if (issue.path[0] === "newPassword") next.newPassword ??= issue.message;
      else linkError = issue.message;
    }
    if (newPassword !== textField(form, "confirm")) next.confirm = "Passwords don't match.";
    setErrors(next);
    setFormError(linkError);
    if (!parsed.success || next.confirm) return;
    setBusy(true);
    try {
      await apiFetch("/password-reset", { method: "POST", body: parsed.data });
      setDone(true);
    } catch (error) {
      setFormError(
        error instanceof ApiClientError ? error.message : "Couldn't set the password. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (token === undefined) return <p className="text-ink-muted">Reading the link…</p>;
  if (done) {
    return (
      <div role="status" className="flex flex-col gap-3">
        <p>Your new password is set, and every browser has been signed out.</p>
        <Link href="/sign-in" className="text-accent underline underline-offset-2">
          Sign in with the new password
        </Link>
      </div>
    );
  }
  if (token === "") {
    return (
      <div className="flex flex-col gap-3">
        <p>This page needs a reset link.</p>
        <ResetHelp />
        <Link href="/sign-in" className="text-accent underline underline-offset-2">
          Back to sign in
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4" noValidate>
      <TextField
        label="New password"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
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
      <Button type="submit" variant="primary" busy={busy}>
        Set new password
      </Button>
    </form>
  );
}

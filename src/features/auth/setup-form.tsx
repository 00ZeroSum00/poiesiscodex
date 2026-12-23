"use client";

import { useRouter } from "next/navigation";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { ApiClientError, apiFetch } from "@/features/api/client.ts";
import { authClient } from "@/features/auth/auth-client.ts";
import { textField } from "@/features/auth/form-data.ts";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/password-policy.ts";
import { ownerSetupSchema } from "@/shared/schemas/setup.ts";

type FieldErrors = Partial<Record<"token" | "name" | "email" | "password" | "confirm", string>>;

export function SetupForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      token: textField(form, "token"),
      name: textField(form, "name"),
      email: textField(form, "email"),
      password: textField(form, "password"),
    };
    const parsed = ownerSetupSchema.safeParse(input);
    const next: FieldErrors = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof FieldErrors;
        next[key] ??= issue.message;
      }
    }
    if (input.password !== textField(form, "confirm")) next.confirm = "Passwords don't match.";
    setErrors(next);
    setFormError(null);
    if (!parsed.success || next.confirm) return;

    setBusy(true);
    try {
      await apiFetch("/setup", { method: "POST", body: parsed.data });
    } catch (error) {
      setBusy(false);
      setFormError(error instanceof ApiClientError ? error.message : "Setup failed.");
      return;
    }
    const signIn = await authClient.signIn.email({
      email: parsed.data.email,
      password: parsed.data.password,
    });
    if (signIn.error) {
      router.replace("/sign-in");
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4" noValidate>
      <TextField
        label="Setup token"
        name="token"
        autoComplete="off"
        spellCheck={false}
        hint="Printed once by the setup-token command on that computer. It expires after 30 minutes."
        error={errors.token}
      />
      <TextField label="Your name" name="name" autoComplete="name" error={errors.name} />
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        error={errors.email}
      />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        error={errors.password}
      />
      <TextField
        label="Confirm password"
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
        Create owner account
      </Button>
    </form>
  );
}

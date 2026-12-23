"use client";

import { useRouter } from "next/navigation";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { authClient } from "@/features/auth/auth-client.ts";
import { textField } from "@/features/auth/form-data.ts";

export function SignInForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await authClient.signIn.email({
      email: textField(form, "email"),
      password: textField(form, "password"),
    });
    if (result.error) {
      setBusy(false);
      if (result.error.status === 429) {
        setError(result.error.message ?? "Too many attempts. Wait a little and try again.");
      } else if (result.error.status === 401) {
        setError("Email or password is incorrect.");
      } else {
        setError("Couldn't sign in. Check that the server is running and try again.");
      }
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4" noValidate>
      <TextField label="Email" name="email" type="email" autoComplete="username" required />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
      />
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" variant="primary" busy={busy}>
        Sign in
      </Button>
    </form>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "@/features/auth/auth-card.tsx";
import { ResetHelp } from "@/features/auth/reset-help.tsx";
import { SignInForm } from "@/features/auth/sign-in-form.tsx";
import { currentActor } from "@/server/auth/page-session.ts";
import { db } from "@/server/db/client.ts";
import { isSetupComplete } from "@/server/services/setup/bootstrap.ts";

export const metadata = { title: "Sign in" };

export default async function SignInPage() {
  if (await currentActor()) redirect("/");
  if (!(await isSetupComplete(db))) {
    return (
      <AuthCard title="Finish setting up">
        <p className="text-ink-muted">
          No owner account exists yet.{" "}
          <Link href="/setup" className="text-accent underline underline-offset-2">
            Create the owner account
          </Link>{" "}
          to start using PoiesisCodex.
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Sign in">
      <SignInForm />
      <details className="mt-4">
        <summary className="cursor-pointer text-ink-muted">Forgot your password?</summary>
        <div className="mt-2">
          <ResetHelp />
        </div>
      </details>
    </AuthCard>
  );
}

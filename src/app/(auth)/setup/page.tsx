import Link from "next/link";
import { AuthCard } from "@/features/auth/auth-card.tsx";
import { SetupForm } from "@/features/auth/setup-form.tsx";
import { db } from "@/server/db/client.ts";
import { isSetupComplete } from "@/server/services/setup/bootstrap.ts";

export const metadata = { title: "Owner setup" };

export default async function SetupPage() {
  if (await isSetupComplete(db)) {
    return (
      <AuthCard title="Setup is complete">
        <p className="text-ink-muted">
          The owner account already exists.{" "}
          <Link href="/sign-in" className="text-accent underline underline-offset-2">
            Sign in
          </Link>
          .
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Create the owner account">
      <p className="mb-4 text-ink-muted">
        On the computer running PoiesisCodex, open a terminal in its folder and run{" "}
        <code className="rounded bg-sunken px-1 font-mono text-control">
          node scripts/prod-owner-token.ts
        </code>{" "}
        (for a development copy,{" "}
        <code className="rounded bg-sunken px-1 font-mono text-control">
          pnpm owner:setup-token
        </code>
        ) and paste the token below. There is no default password.
      </p>
      <SetupForm />
    </AuthCard>
  );
}

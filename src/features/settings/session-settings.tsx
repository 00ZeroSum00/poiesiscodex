"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { authClient } from "@/features/auth/auth-client.ts";

interface SessionRow {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent?: string | null | undefined;
}

function describeAgent(agent: string | null | undefined): string {
  if (!agent) return "Unknown browser";
  if (/Edg\//.test(agent)) return "Microsoft Edge";
  if (/Firefox\//.test(agent)) return "Firefox";
  if (/Chrome\//.test(agent)) return "Chrome";
  if (/Safari\//.test(agent)) return "Safari";
  return "Browser";
}

export function SessionSettings() {
  const router = useRouter();
  const toast = useToast();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void authClient.listSessions().then((result) => {
      if (cancelled) return;
      if (result.error) setFailed(true);
      else setSessions(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section aria-labelledby="sessions-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="sessions-heading" className="text-base font-semibold">
          Signed-in browsers
        </h2>
        <p className="text-ink-muted">Sessions last 7 days and renew while you use the app.</p>
      </div>
      {failed ? (
        <p role="alert" className="text-danger">
          Couldn&apos;t load sessions. Reload the page to try again.
        </p>
      ) : sessions === null ? (
        <p className="text-ink-muted">Loading sessions…</p>
      ) : (
        <ul className="divide-y divide-rule rounded-[var(--radius-panel)] border border-rule">
          {sessions.map((session) => (
            <li key={session.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
              <span>{describeAgent(session.userAgent)}</span>
              <span className="text-xs text-ink-muted">
                Signed in {new Date(session.createdAt).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="border-t border-rule pt-4">
        <ConfirmDialog
          title="Sign out of every browser?"
          description="All sessions end, including this one. You'll need your password to sign in again."
          confirmLabel="Sign out everywhere"
          danger
          onConfirm={async () => {
            const result = await authClient.revokeSessions();
            if (result.error) {
              toast.show({ title: "Couldn't sign out everywhere", tone: "danger" });
              return;
            }
            router.replace("/sign-in");
            router.refresh();
          }}
          trigger={(open) => (
            <Button variant="danger" icon={<LogOut size={16} aria-hidden />} onClick={open}>
              Sign out everywhere
            </Button>
          )}
        />
      </div>
    </section>
  );
}

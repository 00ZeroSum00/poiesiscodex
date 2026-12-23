import type { ReactNode } from "react";
import { FullLogo } from "@/components/ui/logo.tsx";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-backdrop flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm rounded-[var(--radius-panel)] border border-rule bg-paper p-6 shadow-[var(--glow)]">
        <div className="mb-4 flex justify-center">
          <FullLogo size={168} />
        </div>
        <h1 className="mb-4 text-title font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

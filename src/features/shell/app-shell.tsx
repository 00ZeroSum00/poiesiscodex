"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/ui/logo.tsx";
import { cn } from "@/components/ui/cn.ts";
import { SearchLauncher } from "@/features/search/search-dialog.tsx";
import { AccountMenu, ThemeMenu } from "@/features/shell/user-menus.tsx";

function NavLink({ href, children }: { href: string; children: ReactNode }) {
  const pathname = usePathname();
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-[var(--radius-control)] px-2 py-1 text-control",
        active ? "bg-accent-wash text-ink" : "text-ink-muted hover:bg-sunken hover:text-ink",
      )}
    >
      {children}
    </Link>
  );
}

export function AppShell({
  user,
  children,
}: {
  user: { name: string; email: string };
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-paper focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header className="brand-edge sticky top-0 z-30 flex h-12 items-center gap-3 border-b border-rule bg-surface px-3 sm:px-4">
        <Link href="/" aria-label="PoiesisCodex library" className="rounded">
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="ml-2 hidden items-center gap-1 sm:flex">
          <NavLink href="/">Library</NavLink>
          <NavLink href="/prompts">Prompts</NavLink>
          <NavLink href="/settings">Settings</NavLink>
          <NavLink href="/help">Help</NavLink>
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <SearchLauncher />
          <ThemeMenu />
          <AccountMenu user={user} />
        </div>
      </header>
      <main id="main" className="flex flex-1 flex-col">
        {children}
      </main>
    </div>
  );
}

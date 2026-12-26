"use client";

import { CircleHelp, Lock, LogOut, Monitor, Moon, ScrollText, Settings, Sun } from "lucide-react";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui/menu.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { authClient } from "@/features/auth/auth-client.ts";
import { desktopBridge, useEdition, usePinState } from "@/features/edition/edition.tsx";
import { useTheme } from "@/features/theme/theme-provider.tsx";
import type { Theme } from "@/shared/schemas/preferences.ts";

// Theme and account menus shared by the library shell and the project shell.

const THEME_ICON: Record<Theme, ReactNode> = {
  system: <Monitor size={16} aria-hidden />,
  light: <Sun size={16} aria-hidden />,
  dark: <Moon size={16} aria-hidden />,
};
const THEME_LABEL: Record<Theme, string> = { system: "Match system", light: "Light", dark: "Dark" };

export function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  return (
    <Menu
      label="Theme"
      trigger={
        <IconButton
          label={`Theme: ${THEME_LABEL[theme]}`}
          icon={<BrandIcon name="theme-toggle" size={26} />}
        />
      }
    >
      <MenuLabel>Theme</MenuLabel>
      {(Object.keys(THEME_LABEL) as Theme[]).map((option) => (
        <MenuItem
          key={option}
          icon={THEME_ICON[option]}
          onSelect={() => {
            void setTheme(option).then((problem) => {
              if (problem)
                toast.show({ title: "Theme not saved", description: problem, tone: "danger" });
            });
          }}
        >
          <span className="flex-1">{THEME_LABEL[option]}</span>
          {option === theme ? <span className="text-xs text-ink-muted">Current</span> : null}
        </MenuItem>
      ))}
    </Menu>
  );
}

export function AccountMenu({ user }: { user: { name: string; email: string } }) {
  const router = useRouter();
  // The Windows program signs in by itself, with an address nobody needs to know.
  const inBrowser = useEdition() !== "windows";
  const pin = usePinState();
  return (
    <Menu
      label="Account"
      trigger={
        <IconButton label="Account" icon={<BrandIcon name="character-profile" size={26} />} />
      }
    >
      <MenuLabel>
        <span className="block font-medium text-ink">{user.name}</span>
        {inBrowser ? <span className="block">{user.email}</span> : null}
      </MenuLabel>
      <MenuSeparator />
      <MenuItem
        icon={<ScrollText size={16} aria-hidden />}
        onSelect={() => {
          router.push("/prompts");
        }}
      >
        Prompts
      </MenuItem>
      <MenuItem
        icon={<Settings size={16} aria-hidden />}
        onSelect={() => {
          router.push("/settings");
        }}
      >
        Settings
      </MenuItem>
      <MenuItem
        icon={<CircleHelp size={16} aria-hidden />}
        onSelect={() => {
          router.push("/help");
        }}
      >
        Help
      </MenuItem>
      {pin?.set ? (
        <MenuItem
          icon={<Lock size={16} aria-hidden />}
          onSelect={() => {
            void desktopBridge()?.lockNow();
          }}
        >
          Lock now
        </MenuItem>
      ) : null}
      {inBrowser ? (
        <MenuItem
          icon={<LogOut size={16} aria-hidden />}
          onSelect={() => {
            void authClient.signOut().finally(() => {
              router.replace("/sign-in");
              router.refresh();
            });
          }}
        >
          Sign out
        </MenuItem>
      ) : null}
    </Menu>
  );
}

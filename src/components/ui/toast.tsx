"use client";

import { X } from "lucide-react";
import { Toast as RadixToast } from "radix-ui";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn.ts";

type ToastTone = "info" | "ok" | "danger";
interface ToastItem {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastApi {
  show: (toast: { title: string; description?: string; tone?: ToastTone }) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>.");
  return api;
}

const TONE: Record<ToastTone, string> = {
  info: "border-l-info",
  ok: "border-l-ok",
  danger: "border-l-danger",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const show = useCallback<ToastApi["show"]>(({ title, description, tone = "info" }) => {
    setToasts((current) => [
      ...current,
      { id: Date.now() + Math.random(), title, tone, ...(description ? { description } : {}) },
    ]);
  }, []);
  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      <RadixToast.Provider swipeDirection="right" duration={5000}>
        {children}
        {toasts.map((toast) => (
          <RadixToast.Root
            key={toast.id}
            onOpenChange={(open) => {
              if (!open) setToasts((current) => current.filter((item) => item.id !== toast.id));
            }}
            className={cn(
              // Clicks pass through to the page: a message never blocks what is under it.
              "pointer-events-none flex items-start gap-3 rounded-[var(--radius-panel)] border border-l-4 border-rule bg-paper p-3 shadow-float",
              TONE[toast.tone],
            )}
          >
            <div className="flex-1">
              <RadixToast.Title className="font-medium">{toast.title}</RadixToast.Title>
              {toast.description ? (
                <RadixToast.Description className="text-ink-muted">
                  {toast.description}
                </RadixToast.Description>
              ) : null}
            </div>
            <RadixToast.Close
              aria-label="Dismiss"
              className="pointer-events-auto rounded p-0.5 hover:bg-sunken"
            >
              <X size={14} aria-hidden />
            </RadixToast.Close>
          </RadixToast.Root>
        ))}
        <RadixToast.Viewport className="pointer-events-none fixed top-14 left-1/2 z-50 flex w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 flex-col sm:top-auto sm:bottom-12 gap-2 outline-none" />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

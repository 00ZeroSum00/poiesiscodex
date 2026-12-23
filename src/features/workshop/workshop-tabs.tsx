"use client";

import { useCallback, useEffect, useState } from "react";
import { Tabs } from "@/components/ui/tabs.tsx";
import { ChatPanel, type ChatPlace } from "@/features/chat/chat-panel.tsx";
import { useWorkingTabs, type TabView } from "@/features/tabs/tabs-context.tsx";
import { ContextPreview } from "@/features/workshop/context-preview.tsx";

/** Workshop: chat about the story, or inspect exactly what a task would send. */
export function WorkshopTabs({ novelId, open }: { novelId: string; open?: ChatPlace }) {
  const { registerView } = useWorkingTabs();
  const [section, setSection] = useState("chat");
  // A conversation's working tab (ADR-151) shows it here, also from Context preview.
  const [go, setGo] = useState<{ threadId: string; archived: boolean; ask: number } | null>(null);
  const show = useCallback<NonNullable<TabView["show"]>>((item, info) => {
    setGo((current) => ({
      threadId: item.id,
      archived: info?.archived ?? false,
      ask: (current?.ask ?? 0) + 1,
    }));
    setSection("chat");
    return true;
  }, []);
  useEffect(() => {
    // While the chat is shown it registers itself, with the place in the conversation.
    if (section === "chat") return;
    return registerView("chat", { show, place: () => null });
  }, [section, registerView, show]);
  return (
    <Tabs
      label="Workshop"
      onChange={setSection}
      {...(go ? { openOn: { tab: "chat", ask: go.ask } } : {})}
      tabs={[
        {
          value: "chat",
          label: "Chat",
          content: (
            <ChatPanel
              novelId={novelId}
              show={show}
              {...(open ? { open } : {})}
              {...(go ? { go } : {})}
            />
          ),
        },
        {
          value: "preview",
          label: "Context preview",
          content: <ContextPreview novelId={novelId} />,
        },
      ]}
    />
  );
}

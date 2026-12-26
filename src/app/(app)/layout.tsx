import type { ReactNode } from "react";
import { UpdateNotice } from "@/features/shell/update-notice.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

// Every signed-in page lives under this group. The library pages use the app shell
// ((main)/layout.tsx); a novel's pages use the project shell (novels/[novelId]/layout.tsx).
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  await requireActor();
  return (
    <>
      {children}
      <UpdateNotice />
    </>
  );
}

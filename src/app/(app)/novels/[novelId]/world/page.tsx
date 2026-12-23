import { redirect } from "next/navigation";

/** World opens on its first tool, the Chronology (P14-03). */
export default async function WorldPage({ params }: { params: Promise<{ novelId: string }> }) {
  const { novelId } = await params;
  redirect(`/novels/${novelId}/world/chronology`);
}

import { redirect } from "next/navigation";

export default async function ProjectHome({ params }: { params: Promise<{ novelId: string }> }) {
  const { novelId } = await params;
  redirect(`/novels/${novelId}/plan`);
}

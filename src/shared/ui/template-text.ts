import type { TemplateDto } from "@/shared/schemas/structure.ts";

/** "3 acts, 9 chapters, 27 scenes; 4 labels, 2 Codex fields, writing defaults" (ADR-117). */
export function describeTemplate(t: TemplateDto): string {
  const outline = `${String(t.counts.acts)} acts, ${String(t.counts.chapters)} chapters, ${String(t.counts.scenes)} scenes`;
  if (!t.setup) return outline;
  const extra = [
    ...(t.setup.labels > 0
      ? [`${String(t.setup.labels)} label${t.setup.labels === 1 ? "" : "s"}`]
      : []),
    ...(t.setup.fields > 0
      ? [`${String(t.setup.fields)} Codex field${t.setup.fields === 1 ? "" : "s"}`]
      : []),
    ...(t.setup.settings ? ["writing and export defaults"] : []),
  ];
  return extra.length > 0 ? `${outline}; ${extra.join(", ")}` : outline;
}

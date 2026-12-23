"use client";

import type { ContextPreviewDto, ManifestItem } from "@/shared/schemas/context.ts";

// What a context preview shows (CTX-010): problems and notes, the budget meter, every source
// with its reason and status, and the exact messages. Shared by the Workshop, the editor's AI
// drafts and Workshop chat.

export const STATUS_LABEL: Record<ManifestItem["status"], string> = {
  included: "Sent",
  truncated: "Shortened",
  dropped: "Left out",
  excluded: "Not sent",
};
export const REASON_LABEL: Record<ManifestItem["reason"], string> = {
  prompt: "Prompt",
  task: "Task",
  explicit: "You chose it",
  pov: "Point of view",
  reference: "Scene reference",
  detected: "Named in the text",
  always: "Always included",
  window: "Nearby prose",
  outline: "Outline",
  history: "Earlier in the conversation",
};
export const TYPE_LABEL: Record<ManifestItem["type"], string> = {
  instructions: "Instructions",
  request: "Request",
  beat: "Beat",
  selection: "Selection",
  scene_text: "Scene",
  prose: "Prose",
  scene_summary: "Summary",
  codex: "Codex",
  snippet: "Musing",
  outline: "Outline",
  message: "Message",
  persona: "Persona",
  research: "Research",
};

export function PreviewResult({ preview }: { preview: ContextPreviewDto }) {
  const b = preview.budget;
  const used = Math.min(
    100,
    Math.round((b.estimate / Math.max(1, b.contextToUse - b.reservedOutput)) * 100),
  );
  return (
    <div className="flex flex-col gap-4">
      {preview.issues.length > 0 && (
        <ul aria-label="Problems and notes" className="flex flex-col gap-1">
          {preview.issues.map((issue) => (
            <li
              key={`${issue.code}:${issue.message}`}
              className={`rounded border p-2 text-sm ${issue.blocking ? "border-danger text-danger" : "border-rule"}`}
            >
              {issue.blocking ? "Problem: " : "Note: "}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      <div>
        <p className="text-sm">
          About <strong>{b.estimate.toLocaleString()}</strong> of{" "}
          {(b.contextToUse - b.reservedOutput).toLocaleString()} tokens (estimate) ·{" "}
          {b.contextToUse.toLocaleString()} context
          {b.source === "assumed"
            ? " (assumed)"
            : b.source === "owner"
              ? " (your setting)"
              : ""} · {b.reservedOutput.toLocaleString()} kept for the answer
        </p>
        <div
          className="mt-1 h-2 w-full rounded bg-sunken"
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
        >
          <div
            className={`h-2 rounded ${used >= 100 ? "bg-danger" : "bg-accent"}`}
            style={{ width: `${String(used)}%` }}
          />
        </div>
        <p className="mt-1 text-xs text-ink-muted">
          Prompt: {preview.prompt.name} (
          {preview.prompt.source === "explicit" ? "chosen" : `${preview.prompt.source} default`})
          {preview.persona &&
            ` · Persona: ${preview.persona.name} (${preview.persona.placement === "replaced" ? "in place of Writing partner" : "added at the start"})`}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Sources considered</caption>
          <thead className="text-ink-muted">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                Source
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                Why
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                Status
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Tokens
              </th>
            </tr>
          </thead>
          <tbody>
            {preview.manifest.map((m) => (
              <tr key={`${m.type}:${m.id}`} className="border-t border-rule align-top">
                <td className="py-1 pr-2">
                  <span className="text-ink-muted">{TYPE_LABEL[m.type]}:</span> {m.label}
                </td>
                <td className="py-1 pr-2">{REASON_LABEL[m.reason]}</td>
                <td className="py-1 pr-2">
                  {STATUS_LABEL[m.status]}
                  {m.note ? <span className="block text-xs text-ink-muted">{m.note}</span> : null}
                </td>
                <td className="py-1 text-right tabular-nums">~{m.estimate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-2">
        {preview.messages.map((m, i) => (
          <details
            key={i}
            open={i === preview.messages.length - 1}
            className="rounded border border-rule p-2"
          >
            <summary className="cursor-pointer font-medium">
              {m.role === "system"
                ? "Instructions (system message)"
                : m.role === "assistant"
                  ? "Earlier answer (assistant message)"
                  : i === preview.messages.length - 1
                    ? "Request (user message)"
                    : "Earlier message (user message)"}
            </summary>
            <pre
              data-testid={`message-${m.role}`}
              className="mt-2 max-h-96 overflow-auto font-mono text-xs break-words whitespace-pre-wrap"
            >
              {m.content}
            </pre>
          </details>
        ))}
      </div>
    </div>
  );
}

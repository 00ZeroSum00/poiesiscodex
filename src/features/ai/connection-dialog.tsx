"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { apiFetch, errorMessage, newIdempotencyKey } from "@/features/api/client.ts";
import type {
  AiStatusDto,
  ConnectionDto,
  ConnectionUpdate,
  ProviderTypeDto,
} from "@/shared/schemas/ai.ts";

// Add or edit a connection (AI-005). The API key field is write-only: it is never filled
// from the server; leaving it empty keeps the saved key.

const DEFAULT_URL: Record<ProviderTypeDto, string> = {
  ollama: "http://127.0.0.1:11434",
  openai_compatible: "http://127.0.0.1:1234/v1",
  mock: "",
};

export function ConnectionDialog({
  open,
  onOpenChange,
  status,
  editing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: AiStatusDto;
  editing: ConnectionDto | null;
  onSaved: (connection: ConnectionDto) => void;
}) {
  // The parent remounts this dialog (key) for each open, so initial state is per edit.
  const [type, setType] = useState<ProviderTypeDto>(editing?.type ?? "ollama");
  const [name, setName] = useState(editing?.name ?? "Local Ollama");
  const [baseUrl, setBaseUrl] = useState(
    editing?.baseUrl ?? status.suggestedOllamaUrl ?? DEFAULT_URL.ollama,
  );
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [timeout, setTimeoutSeconds] = useState(String(editing?.timeoutSeconds ?? 300));
  const [concurrency, setConcurrency] = useState(String(editing?.maxConcurrency ?? 1));
  const [consent, setConsent] = useState(editing?.cloudConsent ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(newIdempotencyKey);

  const typeOptions = [
    { value: "ollama", label: "Ollama" },
    { value: "openai_compatible", label: "OpenAI-compatible (LM Studio and others)" },
    ...(status.mockAvailable
      ? [{ value: "mock", label: "Test provider (automated tests only)" }]
      : []),
  ];

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const common = {
        name,
        timeoutSeconds: Number(timeout),
        maxConcurrency: Number(concurrency),
      };
      let saved: ConnectionDto;
      if (editing) {
        const body: ConnectionUpdate = {
          expectedVersion: editing.version,
          ...common,
          ...(editing.type === "mock" ? {} : { baseUrl }),
          ...(removeKey ? { apiKey: null } : apiKey ? { apiKey } : {}),
          ...(editing.location === "cloud" ? { cloudConsent: consent } : {}),
        };
        saved = await apiFetch<ConnectionDto>(`/ai/connections/${editing.id}`, {
          method: "PATCH",
          body,
        });
      } else {
        saved = await apiFetch<ConnectionDto>("/ai/connections", {
          method: "POST",
          headers: { "idempotency-key": key },
          body: {
            ...common,
            type,
            baseUrl: type === "mock" ? "" : baseUrl,
            ...(apiKey ? { apiKey } : {}),
            cloudConsent: consent,
          },
        });
      }
      onSaved(saved);
      onOpenChange(false);
    } catch (caught) {
      setError(errorMessage(caught, "The connection could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  const isMock = (editing?.type ?? type) === "mock";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit ${editing.name}` : "Add an AI connection"}
      description="PoiesisCodex checks the address before saving. Nothing is sent to a model until you use it."
      wide
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {!editing && (
          <SelectField
            label="Kind"
            value={type}
            options={typeOptions}
            onChange={(event) => {
              const next = event.target.value as ProviderTypeDto;
              setType(next);
              setBaseUrl(
                next === "ollama"
                  ? (status.suggestedOllamaUrl ?? DEFAULT_URL.ollama)
                  : DEFAULT_URL[next],
              );
              setName(
                next === "ollama"
                  ? "Local Ollama"
                  : next === "mock"
                    ? "Test provider"
                    : "Local server",
              );
            }}
          />
        )}
        <TextField
          label="Name"
          value={name}
          maxLength={80}
          required
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        {!isMock && (
          <TextField
            label="Address"
            value={baseUrl}
            required
            inputMode="url"
            hint={
              (editing?.type ?? type) === "openai_compatible"
                ? "Include the version path, for example http://127.0.0.1:1234/v1."
                : `Local addresses must be listed in AI_LOCAL_ENDPOINTS (now: ${status.localEndpoints.join(", ") || "none"}).`
            }
            onChange={(event) => {
              setBaseUrl(event.target.value);
            }}
          />
        )}
        {!isMock && (
          <TextField
            label="API key (optional)"
            type="password"
            autoComplete="off"
            value={apiKey}
            disabled={removeKey || !status.encryptionKey}
            hint={
              !status.encryptionKey
                ? "Keys cannot be saved until DATA_ENCRYPTION_KEY is set on the server."
                : editing?.hasSecret
                  ? "A key is saved. Leave empty to keep it, or type a new one."
                  : "Stored encrypted on the server and never shown again."
            }
            onChange={(event) => {
              setApiKey(event.target.value);
            }}
          />
        )}
        {editing?.hasSecret && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={removeKey}
              onChange={(event) => {
                setRemoveKey(event.target.checked);
              }}
            />
            Remove the saved key
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Time limit (seconds)"
            type="number"
            min={5}
            max={1800}
            value={timeout}
            onChange={(event) => {
              setTimeoutSeconds(event.target.value);
            }}
          />
          <TextField
            label="Generations at a time"
            type="number"
            min={1}
            max={8}
            value={concurrency}
            hint="One is right for a single local GPU."
            onChange={(event) => {
              setConcurrency(event.target.value);
            }}
          />
        </div>
        {status.cloudAllowed && !isMock && (
          <label className="flex items-start gap-2 rounded-[var(--radius-control)] border border-danger p-2">
            <input
              type="checkbox"
              checked={consent}
              className="mt-1"
              onChange={(event) => {
                setConsent(event.target.checked);
              }}
            />
            <span>
              If this address is on the internet, I agree that the text I send with this connection
              leaves this computer and goes to that provider. (Not needed for local addresses.)
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            {editing ? "Save changes" : "Add connection"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

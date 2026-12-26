"use client";

import { Lock } from "lucide-react";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { textField } from "@/features/auth/form-data.ts";
import { desktopBridge, notePinChanged, usePinState } from "@/features/edition/edition.tsx";

// Settings → PIN and lock, in the Windows edition only (P20-04). The program checks the PIN;
// the page only passes on what is typed.

type Task = "add" | "change" | "remove";
type Errors = Partial<Record<"present" | "pin" | "again" | "form", string>>;

const TITLE: Record<Task, string> = {
  add: "Add a PIN",
  change: "Change PIN",
  remove: "Remove PIN",
};
const LOCK_TIMES = [
  { value: "", label: "Never" },
  ...[5, 10, 15, 30, 60].map((n) => ({
    value: String(n),
    label: n === 60 ? "After 1 hour" : `After ${String(n)} minutes`,
  })),
];

function wrongPin(wait: number): string {
  if (wait === 0) return "That isn't your PIN.";
  const time = wait < 60 ? `${String(wait)} seconds` : `${String(Math.ceil(wait / 60))} minutes`;
  return `That isn't your PIN, or there is a pause after wrong tries. Try again in ${time}.`;
}

export function PinSettings() {
  const state = usePinState();
  const toast = useToast();
  const [task, setTask] = useState<Task | null>(null);
  const [code, setCode] = useState<string | null>(null);

  if (!state) return <p className="text-ink-muted">Loading…</p>;
  return (
    <section aria-labelledby="pin-heading" className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col items-start gap-3">
        <h2 id="pin-heading" className="text-base font-semibold">
          PIN
        </h2>
        <p className="max-w-prose text-ink-muted">
          {state.set
            ? "PoiesisCodex asks for your PIN when it opens."
            : "There is no PIN: PoiesisCodex opens straight to your books. You can add one."}{" "}
          A PIN keeps other people who use this computer out of the app. It doesn&apos;t encrypt
          your files.
        </p>
        <div className="flex flex-wrap gap-2">
          {(state.set ? (["change", "remove"] as const) : (["add"] as const)).map((each) => (
            <Button
              key={each}
              variant={each === "add" ? "primary" : "secondary"}
              onClick={() => {
                setTask(each);
              }}
            >
              {TITLE[each]}…
            </Button>
          ))}
        </div>
      </div>
      {state.set ? (
        <div className="flex flex-col items-start gap-3">
          <h2 className="text-base font-semibold">Lock</h2>
          <SelectField
            label="Lock when PoiesisCodex isn't used"
            hint="With a time set, it also locks when Windows is locked or the computer sleeps. What you were writing stays open behind the PIN."
            options={LOCK_TIMES}
            value={state.lockAfter === null ? "" : String(state.lockAfter)}
            onChange={(event) => {
              void desktopBridge()
                ?.setLockAfter(event.target.value ? Number(event.target.value) : null)
                .then(notePinChanged, () => {
                  toast.show({ title: "The time wasn't saved", tone: "danger" });
                });
            }}
          />
          <Button
            icon={<Lock size={16} aria-hidden />}
            onClick={() => {
              void desktopBridge()?.lockNow();
            }}
          >
            Lock now
          </Button>
        </div>
      ) : null}
      <Dialog
        open={task !== null}
        onOpenChange={(open) => {
          if (!open) setTask(null);
        }}
        title={task ? TITLE[task] : ""}
      >
        {task ? (
          <PinForm
            task={task}
            onDone={(newCode) => {
              setTask(null);
              setCode(newCode);
              notePinChanged();
              if (!newCode) toast.show({ title: "The PIN was removed" });
            }}
          />
        ) : null}
      </Dialog>
      {code ? (
        <CodeDialog
          code={code}
          onClose={() => {
            setCode(null);
          }}
        />
      ) : null}
    </section>
  );
}

function PinForm({ task, onDone }: { task: Task; onDone: (code: string | null) => void }) {
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const [present, pin, again] = ["present", "pin", "again"].map((name) => textField(form, name));
    const next: Errors = {};
    if (task !== "add" && !present) next.present = "Enter your present PIN.";
    if (task !== "remove") {
      if (!/^\d{4,12}$/.test(pin ?? "")) next.pin = "Use 4 to 12 digits.";
      else if (pin !== again) next.again = "The two PINs aren't the same.";
    }
    setErrors(next);
    const bridge = desktopBridge();
    if (Object.keys(next).length > 0 || !bridge) return;
    setBusy(true);
    try {
      const result =
        task === "remove"
          ? { ...(await bridge.removePin(present ?? "")), code: null }
          : await bridge.setPin(present ?? "", pin ?? "");
      if (result.done) onDone(result.code);
      else setErrors({ present: wrongPin(result.wait) });
    } catch {
      setErrors({ form: "The PIN wasn't changed. Close PoiesisCodex and try again." });
    } finally {
      setBusy(false);
    }
  }

  const digits = {
    type: "password",
    inputMode: "numeric",
    autoComplete: "off",
    maxLength: 12,
  } as const;
  return (
    <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4" noValidate>
      {task === "add" ? null : (
        <TextField label="Present PIN" name="present" error={errors.present} {...digits} />
      )}
      {task === "remove" ? (
        <p className="text-ink-muted">
          PoiesisCodex will then open without asking. Your recovery code stops working.
        </p>
      ) : (
        <>
          <TextField
            label="New PIN"
            name="pin"
            hint="4 to 12 digits."
            error={errors.pin}
            {...digits}
          />
          <TextField label="The same PIN again" name="again" error={errors.again} {...digits} />
          <p className="text-ink-muted">
            Next you get a {task === "change" ? "new " : ""}recovery code, for when you forget the
            PIN.{task === "change" ? " The old code stops working." : ""}
          </p>
        </>
      )}
      {errors.form ? (
        <p role="alert" className="text-danger">
          {errors.form}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant={task === "remove" ? "danger" : "primary"} busy={busy}>
          {TITLE[task]}
        </Button>
      </div>
    </form>
  );
}

function CodeDialog({ code, onClose }: { code: string; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  const [reminded, setReminded] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Escape or a click beside it must not lose the only sight of the code.
        if (!open) setReminded(true);
      }}
      title="Save your recovery code"
      description="Your PIN is set. If you forget it, this code opens your books. It's shown only now, so write it down or save it somewhere other than this computer."
    >
      <div className="flex flex-col items-start gap-4">
        <p className="w-full rounded-[var(--radius-control)] border border-control-rule bg-sunken px-3 py-3 text-center font-mono text-base font-semibold select-text">
          {code}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => {
              void desktopBridge()
                ?.saveCode(code)
                .then(
                  (done) => {
                    if (done) setSaved(true);
                  },
                  () => undefined,
                );
            }}
          >
            Save to a file…
          </Button>
          {saved ? <span role="status">Saved.</span> : null}
        </div>
        {reminded ? (
          <p role="alert" className="text-danger">
            Save the code first, then choose “I&apos;ve saved the code”.
          </p>
        ) : null}
        <Button variant="primary" onClick={onClose}>
          I&apos;ve saved the code
        </Button>
      </div>
    </Dialog>
  );
}

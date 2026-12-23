"use client";

import { ImageDown } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { graphPicture, pngScale, type PictureArea } from "@/features/graph/graph-picture.ts";
import type { StagePicture } from "@/features/graph/graph-stage.ts";
import { fileBase } from "@/shared/review/csv.ts";

type Format = "png" | "svg";

/** Parses "U+0-FF, U+131" and says whether any of the characters is in it. */
function covers(range: string, characters: ReadonlySet<number>): boolean {
  if (!range) return true;
  const parts = range.split(",").map((part) => {
    const [from = "", to = from] = part.trim().replace(/^U\+/i, "").split("-");
    return [parseInt(from, 16), parseInt(to, 16)] as const;
  });
  return [...characters].some((c) => parts.some(([from, to]) => c >= from && c <= to));
}

/**
 * The app's own font as CSS inside the picture, so it looks the same anywhere. Only the parts
 * the text needs; "" (the reader's own font is used) if it can't be read.
 */
async function fontCss(font: string, text: string): Promise<string> {
  const family = (font.split(",")[0] ?? "").trim().replace(/["']/g, "");
  const characters = new Set(Array.from(text, (c) => c.codePointAt(0) ?? 0));
  const faces: string[] = [];
  try {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof CSSFontFaceRule)) continue;
        const { style } = rule;
        const value = (name: string) => style.getPropertyValue(name);
        if (value("font-family").replace(/["']/g, "") !== family) continue;
        if (value("font-style") === "italic" || !covers(value("unicode-range"), characters))
          continue;
        const url = /url\(["']?([^"')]+)["']?\)/.exec(value("src"))?.[1];
        if (!url) continue;
        const response = await fetch(new URL(url, sheet.href ?? document.baseURI));
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        faces.push(
          `@font-face{font-family:"${family}";font-weight:${value("font-weight") || "400"};src:url(data:font/woff2;base64,${btoa(binary)}) format("woff2")}`,
        );
      }
    }
  } catch {
    return "";
  }
  return faces.join("");
}

async function toPng(svg: string, width: number, height: number): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = pngScale(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    // WebKit draws the picture's own font only from the second time on.
    await new Promise((resolve) => setTimeout(resolve, 60));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("no image"));
      }, "image/png");
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function Choice<T extends string>({
  legend,
  name,
  value,
  onChange,
  options,
}: {
  legend: string;
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; hint: string }[];
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex items-start gap-2">
          <input
            type="radio"
            name={name}
            className="mt-1"
            checked={value === option.value}
            onChange={() => {
              onChange(option.value);
            }}
          />
          <span>
            {option.label} <span className="text-ink-muted">{option.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Saves the graph as it is shown (filters, emphasis, theme) with its legend. */
export function SaveImage({
  title,
  picture,
}: {
  title: string;
  picture: () => StagePicture | null;
}) {
  const [open, setOpen] = useState(false);
  const [area, setArea] = useState<PictureArea>("whole");
  const [format, setFormat] = useState<Format>("png");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const source = picture();
    if (!source) return;
    setBusy(true);
    setError(null);
    try {
      const measurer = document.createElement("canvas").getContext("2d");
      if (measurer) measurer.font = `12px ${source.font}`;
      const options = {
        area,
        title: `${title}: graph`,
        measure: (text: string) => measurer?.measureText(text).width ?? text.length * 7,
      };
      const text = `${source.view.nodes.map((node) => node.name).join("")}ABCabc→…,()/:`;
      const { svg, width, height } = graphPicture(source, {
        ...options,
        css: await fontCss(source.font, text),
      });
      const blob =
        format === "svg"
          ? new Blob([svg], { type: "image/svg+xml" })
          : await toPng(svg, width, height);
      download(blob, `${fileBase(`${title} graph`) || "graph"}.${format}`);
      setOpen(false);
    } catch {
      setError("The image couldn't be made. Try SVG, or save only what's on screen.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Button
        variant="secondary"
        icon={<ImageDown size={16} aria-hidden />}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Save as image
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Save the graph as an image"
        description="As it is shown now, with your filters and colours, and a legend. The file is made in this browser."
      >
        <div className="flex flex-col gap-4">
          <Choice
            legend="What"
            name="graph-image-area"
            value={area}
            onChange={setArea}
            options={[
              { value: "whole", label: "Whole graph", hint: "every entry shown, with its name" },
              { value: "view", label: "What’s on screen", hint: "at the current zoom" },
            ]}
          />
          <Choice
            legend="Format"
            name="graph-image-format"
            value={format}
            onChange={setFormat}
            options={[
              { value: "png", label: "PNG", hint: "opens anywhere" },
              {
                value: "svg",
                label: "SVG",
                hint: "stays sharp at any size, for print or drawing apps",
              },
            ]}
          />
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button variant="primary" busy={busy} onClick={() => void save()}>
              Save image
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

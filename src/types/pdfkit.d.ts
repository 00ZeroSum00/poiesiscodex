// The part of pdfkit 0.21 this project uses (the package ships no types of its own).
declare module "pdfkit" {
  import type { Font } from "fontkit";

  interface TextOptions {
    lineBreak?: boolean;
    link?: string;
    goTo?: string;
    baseline?: "alphabetic" | "top";
  }
  interface OutlineItem {
    addItem(title: string, options?: { expanded?: boolean }): OutlineItem;
  }
  export default class PDFDocument {
    constructor(options: {
      size?: [number, number];
      margin?: number;
      /** null: don't load a standard font; every font is embedded. */
      font?: null;
      autoFirstPage?: boolean;
      lang?: string;
      displayTitle?: boolean;
      pdfVersion?: "1.4" | "1.5" | "1.6" | "1.7";
      info?: { Title?: string; Author?: string; Creator?: string; Producer?: string };
    });
    readonly outline: OutlineItem;
    addPage(): this;
    font(font: Font): this;
    fontSize(size: number): this;
    widthOfString(text: string): number;
    text(text: string, x: number, y: number, options?: TextOptions): this;
    addNamedDestination(name: string): void;
    lineWidth(width: number): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    stroke(): this;
    on(event: "data", listener: (chunk: Uint8Array) => void): this;
    on(event: "end", listener: () => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    end(): void;
  }
}

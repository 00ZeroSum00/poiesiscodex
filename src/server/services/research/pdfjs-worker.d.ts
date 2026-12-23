// pdfjs-dist ships no types for its worker module; it is loaded only so the worker code runs
// in the same thread (extract.ts).
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}

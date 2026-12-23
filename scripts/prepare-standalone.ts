// Completes the Next.js standalone build so `node .next/standalone/server.js` can run:
// copies static assets, the public folder (brand icons) and the migration folder (needed by
// the readiness check), then checks that native modules load from the standalone folder
// (sharp needs its libvips libraries, which file tracing can miss) and that pdfjs-dist's
// in-thread worker, used for research text, is there.
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, rm } from "node:fs/promises";

const target = ".next/standalone";
await rm(`${target}/.next/static`, { recursive: true, force: true });
await cp(".next/static", `${target}/.next/static`, { recursive: true });
await rm(`${target}/public`, { recursive: true, force: true });
await cp("public", `${target}/public`, { recursive: true });
await rm(`${target}/prisma/migrations`, { recursive: true, force: true });
await cp("prisma/migrations", `${target}/prisma/migrations`, { recursive: true });

// The fonts PDF export embeds (ADR-146), read at run time from the same place as in development,
// with their licences. Real files, not links into the package store.
const fonts = "node_modules/@fontsource-variable";
for (const family of ["literata", "source-serif-4"]) {
  const to = `${target}/${fonts}/${family}`;
  await rm(to, { recursive: true, force: true });
  await mkdir(`${to}/files`, { recursive: true });
  await cp(`${fonts}/${family}/LICENSE`, `${to}/LICENSE`);
  for (const file of await readdir(`${fonts}/${family}/files`))
    if (/-wght-(normal|italic)\.woff2$/.test(file))
      await cp(`${fonts}/${family}/files/${file}`, `${to}/files/${file}`);
}

const probe = spawnSync(
  process.execPath,
  ["-e", "require('sharp')().metadata().catch(() => {}); process.stdout.write('ok')"],
  { cwd: target, encoding: "utf8" },
);
if (probe.status !== 0 || probe.stdout !== "ok") {
  console.error(probe.stderr);
  console.error("The standalone build cannot load sharp: cover uploads would fail.");
  process.exit(1);
}
const pdf = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    "await import('pdfjs-dist/legacy/build/pdf.worker.mjs'); process.stdout.write('ok')",
  ],
  { cwd: target, encoding: "utf8" },
);
if (pdf.status !== 0 || pdf.stdout !== "ok") {
  console.error(pdf.stderr);
  console.error("The standalone build cannot load pdfjs-dist: research PDFs would not be read.");
  process.exit(1);
}
const making = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `import { readFileSync } from "node:fs";
     const { create } = await import("fontkit");
     const { default: PDFDocument } = await import("pdfkit");
     new PDFDocument({ font: null });
     create(readFileSync("${fonts}/literata/files/literata-latin-wght-normal.woff2"));
     process.stdout.write("ok");`,
  ],
  { cwd: target, encoding: "utf8" },
);
if (making.status !== 0 || making.stdout !== "ok") {
  console.error(making.stderr);
  console.error("The standalone build cannot load pdfkit and the fonts: PDF export would fail.");
  process.exit(1);
}
console.log(
  "Standalone build prepared: static assets, public files and migrations copied; sharp, pdfjs, pdfkit and the PDF fonts load.",
);

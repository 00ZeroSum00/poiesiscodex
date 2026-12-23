import "server-only";

// Splits a byte stream into lines without breaking multi-byte characters (NDJSON, SSE).

export async function* lines(chunks: AsyncIterable<Buffer>): AsyncIterable<string> {
  const decoder = new TextDecoder("utf-8");
  let pending = "";
  for await (const chunk of chunks) {
    pending += decoder.decode(chunk, { stream: true });
    let index = pending.indexOf("\n");
    while (index !== -1) {
      yield pending.slice(0, index).replace(/\r$/, "");
      pending = pending.slice(index + 1);
      index = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) yield pending.replace(/\r$/, "");
}

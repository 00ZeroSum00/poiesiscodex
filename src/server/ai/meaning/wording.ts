// What an embedding model is given besides the text (ADR-150). Some families were trained with
// fixed words before a question and before a passage and find worse without them; these are
// quoted from their model cards. Any other model gets the plain text.

interface Wording {
  query: (text: string) => string;
  passage: (title: string, text: string) => string;
}

const titled = (title: string, text: string) => (title ? `${title}\n${text}` : text);

const PLAIN: Wording = { query: (text) => text, passage: titled };

const FAMILIES: [RegExp, Wording][] = [
  [
    /nomic-embed-text/i,
    {
      query: (text) => `search_query: ${text}`,
      passage: (title, text) => `search_document: ${titled(title, text)}`,
    },
  ],
  [
    /qwen3-embedding/i,
    {
      query: (text) =>
        `Instruct: Given a description, retrieve the passages of a story that match it\nQuery:${text}`,
      passage: titled,
    },
  ],
  [
    /embeddinggemma/i,
    {
      query: (text) => `task: search result | query: ${text}`,
      passage: (title, text) => `title: ${title || "none"} | text: ${text}`,
    },
  ],
];

export const wordingFor = (modelId: string): Wording =>
  FAMILIES.find(([name]) => name.test(modelId))?.[1] ?? PLAIN;

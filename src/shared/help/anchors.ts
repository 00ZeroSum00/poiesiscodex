// Where each part of the app links into Help (ADR-118). A unit test checks every anchor
// exists in the generated guide.
export const HELP_ANCHOR = {
  plan: "planning-acts-chapters-and-scenes",
  write: "writing",
  workshop: "workshop-chat",
  review: "review",
  world: "world-chronology",
  settings: "history-and-storage",
  novel: "inside-a-novel",
} as const;

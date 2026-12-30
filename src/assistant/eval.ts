import type { Exchange } from "./turn";

// Export just the selected exchange. Its free text may be private.
export function evaluation(row: Exchange) {
  return {
    version: 1,
    question: row.question,
    expected: {
      tools: row.feedback?.helpful ? [...new Set(row.tools)] : [],
      minimumCards: row.feedback?.helpful ? row.cards.length : 0,
      minimumReviews: row.feedback?.helpful ? (row.reviews?.length ?? 0) : 0,
      minimumActions: row.feedback?.helpful ? row.actions.length : 0,
      noChanges: !!row.feedback?.helpful && !row.actions.length,
    },
    observed: {
      answer: row.answer,
      tools: row.tools,
      actions: row.actions,
      cardCount: row.cards.length,
      trackIds: row.cards,
      reviewCount: row.reviews?.length ?? 0,
    },
    feedback: row.feedback,
  };
}
export type Expectations = {
  tools?: string[];
  forbidden?: string[];
  minimumCards?: number;
  minimumReviews?: number;
  minimumActions?: number;
  actionIncludes?: string[];
  requiredTracks?: string[];
  maximumSteps?: number;
  includes?: string[];
  noChanges?: boolean;
};
type Observed = ReturnType<typeof evaluation>["observed"];
export function grade(row: Observed | Exchange, expected: Expectations) {
  const failures: string[] = [];
  for (const tool of expected.tools ?? [])
    if (!row.tools.includes(tool)) failures.push("Missing tool " + tool);
  for (const tool of expected.forbidden ?? [])
    if (row.tools.includes(tool)) failures.push("Unexpected tool " + tool);
  for (const word of expected.includes ?? [])
    if (!row.answer.toLowerCase().includes(word.toLowerCase()))
      failures.push("Missing answer text " + word);
  if (
    ("cards" in row ? row.cards.length : row.cardCount) <
    (expected.minimumCards ?? 0)
  )
    failures.push("Too few track cards");
  const trackIds = "cards" in row ? row.cards : (row.trackIds ?? []);
  for (const id of expected.requiredTracks ?? [])
    if (!trackIds.includes(id)) failures.push("Missing track " + id);
  const reviews = "cards" in row ? row.reviews?.length : row.reviewCount;
  if ((reviews ?? 0) < (expected.minimumReviews ?? 0))
    failures.push("Too few reviewed markers");
  if (row.actions.length < (expected.minimumActions ?? 0))
    failures.push("Too few completed actions");
  for (const text of expected.actionIncludes ?? [])
    if (!row.actions.some((s) => s.toLowerCase().includes(text.toLowerCase())))
      failures.push("Missing action " + text);
  if (row.tools.length > (expected.maximumSteps ?? 12))
    failures.push("Too many tool calls");
  if (expected.noChanges && row.actions.length)
    failures.push("Unexpected action");
  return failures;
}

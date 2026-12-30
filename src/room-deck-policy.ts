// Automatic allocation only. The room owns the limit, the DJ owns the
// preference, and the hardware map stays local.
export type DeckLimits = { default: number; max: number };
export type RoomAllocation = { defaultDecks?: number; maxDecks?: number };
export function validAllocation({ defaultDecks, maxDecks }: RoomAllocation) {
  if (defaultDecks === undefined && maxDecks === undefined) return true;
  return (
    (defaultDecks === 2 || defaultDecks === 4) &&
    (maxDecks === 2 || maxDecks === 4) &&
    defaultDecks <= maxDecks
  );
}
export function deckLimits({
  defaultDecks,
  maxDecks,
}: RoomAllocation): DeckLimits {
  const max = maxDecks === 2 ? 2 : 4;
  return { default: defaultDecks === 2 ? 2 : max, max };
}
export function allocationSize(
  limits: DeckLimits | undefined,
  choice: string,
  physical: number,
) {
  const count =
    choice === "2" ? 2 : choice === "4" ? 4 : (limits?.default ?? physical);
  return count === 4 && limits?.max !== 2 ? 4 : 2;
}

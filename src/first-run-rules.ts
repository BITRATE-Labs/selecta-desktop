export function offerSetup(input: {
  desktop: boolean;
  seen?: boolean;
  previousLayout?: boolean;
  invite?: boolean;
  qa?: boolean;
  active?: boolean;
}) {
  return (
    input.desktop &&
    !input.seen &&
    !input.previousLayout &&
    !input.invite &&
    !input.qa &&
    !input.active
  );
}

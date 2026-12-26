// The numbers both Limit flashing versions share. WCAG 2.3.1 counts pairs of
// opposite swings of a tenth of full brightness over a quarter of any patch a
// third of the picture wide, and allows three a second. These are stricter.
/** An area may swing by this much without it counting. */
export const SWING = 0.08;
/** The part of such a patch that must swing together to be a flash. */
export const CROWD = 0.12;
/** The part of it that may go on flashing once it has been turned down. */
export const LEFT = 0.05;
/** How far a patch can be turned down, in steps. */
export const STEPS = [1, 0.75, 0.55, 0.4, 0.28, 0.2, 0.13, 0.07];

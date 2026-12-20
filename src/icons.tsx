// Original 24-unit strokes for the desktop. Every icon-only control has a name.
import { cuePaths } from "./cue-art";
const paths = {
  ...cuePaths,
  disc: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5.5 12a6.5 6.5 0 0 1 6.5-6.5M18.5 12a6.5 6.5 0 0 1-6.5 6.5",
  outbound: "M14 3h7v7M20 4l-10 10M11 5H4v15h15v-7",
  update: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  text: "M2 5H15V8M2 5V8M8.5 5V20M5.5 20H11.5M14 11H22V13M14 11V13M18 11V20M16 20H20",
  cut: "M9 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8.6 8.6l12.2 10.2M8.6 15.4 20.8 5.2",
  headset: "M4 7h16l2 3v7l-2 1h-4l-3-3h-2l-3 3H4l-2-1v-7ZM7 7V5h10v2",
  clock: "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 6.5v6l4 2.5",
  shield:
    "M12 2.5 3.8 6v5.2c0 5.4 3.8 8.4 8.2 10.3 4.4-1.9 8.2-4.9 8.2-10.3V6ZM8.5 11.8l2.5 2.5 4.8-5.1",
  crown: "M2 6.5 7.8 11 12 3l4.2 8L22 6.5l-2.5 10H4.5ZM5 20h14",
  copy: "M8.5 8.5h12v12h-12ZM15.5 5.2v-2h-12v12h2",
  people:
    "M15 19v-1.2c0-3.4-2.4-5.3-6.4-5.3S2 14.4 2 17.8v1.2ZM12.2 6.4a3.7 3.7 0 1 1-7.4 0 3.7 3.7 0 1 1 7.4 0M16 3.8a3.5 3.5 0 0 1 0 6.8M17.5 13c3.3.5 4.5 2.6 4.5 6h-3",
  info: "M21 12a9 9 0 1 0-18 0a9 9 0 1 0 18 0M12 16.5v-5.2M12 7.5v.3",
  ballot: "M5 10V3h14v7M5 10l-3 5v6h20v-6l-3-5M2 15h20M9 7.8l2.1 2.1L15 6",
  signal: "M4 19v-3M9 19v-7M14 19V8M19 19V4",
  remove:
    "M13.5 19v-1c0-3.5-2-5-5.8-5S2 14.5 2 18v1M11.5 6.5a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 1 1 7.2 0M16 10h6",
  one: "M3 4H21V20H3Z",
  dual: "M4 3H16V7H20V21H8V17H4ZM8 17H16V7M11 17V21",
  splitX: "M3 4H21V20H3ZM12 4V20",
  splitY: "M3 4H21V20H3ZM3 12H21",
  quad: "M3 4H21V20H3ZM3 12H21M12 4V20",
  playlist:
    "M3 5H17M3 10H14M3 15H10M20 5V17L17 16Q12 16 12 19Q12 22 17 21Q20 21 20 17M20 5L22 6",
  // A list joined to its source by a chain link: a linked Rekordbox list.
  linkedList:
    "M3 5H19M3 10H15M3 15H9M14 20H13A3 3 0 0 1 13 14H16A3 3 0 0 1 19 17M18 14H19A3 3 0 0 1 19 20H16A3 3 0 0 1 13 17",
  pads: "M2 5H6V10H2ZM10 5H14V10H10ZM18 5H22V10H18ZM2 14H6V19H2ZM10 14H14V19H10ZM18 14H22V19H18Z",
  dots: "M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0 -2M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0 -2M19 11a1 1 0 1 0 0 2a1 1 0 1 0 0 -2",
  center: "M3 12H8 M16 12H21 M9 4H15V20H9Z M12 1V4 M12 20V23",
  warning: "M12 3L22 21H2L12 3ZM12 9V14M12 17V18",
  loadPair: "M6 17V6m-4 4 4-4 4 4m8 7V6m-4 4 4-4 4 4M3 21h18",
  play: "M7 4L21 12 7 20Z",
  pause: "M5 4H10V20H5ZM14 4H19V20H14Z",
  stop: "M5 5H19V19H5Z",
  phones:
    "M3 14V12A9 9 0 0 1 21 12V14M3 13H7V21H5Q3 21 3 19ZM21 13H17V21H19Q21 21 21 19Z",
  speaker: "M3 9H7L12 5V19L7 15H3ZM16 8Q20 12 16 16M19 5Q25 12 19 19",
  speakerOff: "M3 9H7L12 5V19L7 15H3ZM16 9L22 15M16 15L22 9",
  folder: "M2 18V5H9L12 8H21V10M2 19L5 11H22L19 19Z",
  search: "M16 10A6 6 0 1 1 4 10 6 6 0 1 1 16 10M15 15L21 21",
  grid: "M2 6H22M2 18H22M5 3V21M10 3V21M15 3V21M20 3V21",
  jump: "M4 6L11 12L4 18M13 6L20 12L13 18",
  arrow: "M9 5L16 12L9 19",
  plus: "M4 12H20M12 4V20",
  addFlag: "M4 21V3H19L15 8L19 13H4M13 19H21M17 15V23",
  checkpoint: "M5 21V3M5 4H20L16 9L20 14H5Z",
  minus: "M4 12H20",
  zoom: "M16 10A6 6 0 1 1 4 10 6 6 0 1 1 16 10M15 15L21 21M7 10H13M10 7V13",
  lock: "M5 11H19V20H5ZM8 11V7A4 4 0 1 1 16 7V11M12 14V17",
  unlock: "M5 11H19V20H5ZM8 11V7A4 4 0 1 1 16 7M12 14V17",
  link: "M10 7L13 4A5 5 0 0 1 20 11L17 14M14 17L11 20A5 5 0 0 1 4 13L7 10M8 16L16 8",
  swap: "M3 8H20L16 4M21 16H4L8 20",
  snap: "M3 3V21M21 3V21M7 7L12 12L7 17M17 7V17",
  takes: "M3 4V10H9M3 10A9 9 0 1 1 4 17M12 7V12L16 14",
  rec: "M20 12A8 8 0 1 1 4 12 8 8 0 1 1 20 12",
  room: "M10 13Q2 13 2 20H15Q15 13 10 13M12 7A3.5 3.5 0 1 1 5 7 3.5 3.5 0 1 1 12 7M18 5V13M14 9H22",
  midi: "M2 5H22V19H2ZM7 5V13M11 5V13M17 5V13M7 16V19M11 16V19M17 16V19",
  settings:
    "M3 6H8M12 6H21M3 12H14M18 12H21M3 18H6M10 18H21M12 6A2 2 0 1 1 8 6 2 2 0 1 1 12 6M18 12A2 2 0 1 1 14 12 2 2 0 1 1 18 12M10 18A2 2 0 1 1 6 18 2 2 0 1 1 10 18",
  keyboard:
    "M2 5H22V19H2ZM5 9H6M9 9H10M13 9H14M17 9H18M5 12H6M9 12H10M13 12H14M17 12H18M8 15H16",
  eject: "M3 14L12 4L21 14ZM3 19H21",
  close: "M5 5L19 19M5 19L19 5",
  mix: "M2 4H22V20H2ZM9 4V20M15 4V20M5 13H6M18 13H19M12 8V16",
  stack: "M2 4H22V20H2ZM2 9H22M2 14H22M12 14V20",
  browse: "M2 4H22V20H2ZM2 9H22M12 4V9M6 13H18M6 16H18",
  filter: "M2 5H22L14 13V19L10 21V13Z",
  columns: "M3 4H21V20H3ZM9 4V20M15 4V20",
  song: "M9 18V6L20 3V15M9 18A3 2.5 0 1 1 3 18 3 2.5 0 1 1 9 18M20 15A3 2.5 0 1 1 14 15 3 2.5 0 1 1 20 15",
  library: "M4 4V20M9 4V20M14 4L20 20",
  down: "M6 9L12 15L18 9",
  note: "M4 3H20V15L14 21H4ZM8 8H16M8 12H14M14 21V15H20",
  export: "M12 3V16M7 11L12 16L17 11M4 16V21H20V16",
  back: "M9 4L3 10L9 16M3 10H15Q21 10 21 16V20",
  check: "M4 12L9 17L20 6",
  reset: "M4 3V9H10M4 9A8 8 0 1 1 5 17",
  waves: "M2 11V14M6 6V18M10 2V22M14 8V16M18 5V19M22 11V14",
} as const;
export type Glyph = keyof typeof paths;
export function Icon({
  name,
  size = 16,
  reverse = false,
  fill = false,
}: {
  name: Glyph;
  size?: number;
  reverse?: boolean;
  fill?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      fill={fill ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 24 24"
      style={reverse ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d={paths[name]} />
    </svg>
  );
}

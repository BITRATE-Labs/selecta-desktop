// Invented DJs and marks. No one real, no one's logo.
const svg = (w, h, body) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w * 4}" height="${h * 4}" viewBox="0 0 ${w} ${h}">${body}</svg>`,
  );
export const logos = {
  // Wide and white, with a lot of empty space round it.
  "altan/p1": svg(
    560,
    300,
    `<g transform="translate(60 100)"><path d="M8 78 40 22l32 56M96 22v56h46M166 22h50M191 22v56M240 78 272 22l32 56M330 78V22l56 56V22" fill="none" stroke="#fff" stroke-width="13" stroke-linejoin="round" stroke-linecap="round"/><path d="M404 78 432 22" stroke="#ff9853" stroke-width="13" stroke-linecap="round"/></g>`,
  ),
  // Square.
  "kite-hour/p2": svg(
    100,
    100,
    `<circle cx="50" cy="50" r="44" fill="none" stroke="#39dce2" stroke-width="9"/><path d="M30 66 50 26l20 40-20-13z" fill="#39dce2"/>`,
  ),
  // Dark ink on nothing.
  "fliy/p3": svg(
    300,
    100,
    `<path d="M10 12h52v18H30v16h26v17H30v25H10zM80 12h20v58h34v18H80zM150 12h20v76h-20zM190 12h28l20 27 20-27h28l-34 40v36h-20V52z" fill="#12141c"/>`,
  ),
  // Tall.
  "prism-aunt/p4": svg(
    72,
    100,
    `<path d="M36 3 66 28 36 97 6 28z" fill="#bd9aff"/><path d="M36 3v94M6 28h60" stroke="#251a45" stroke-width="5"/>`,
  ),
  // A picture without a clear background.
  "sunday-ferry/p5": svg(
    100,
    100,
    `<path fill="#ffb86b" d="M0 0h100v50H0z"/><path fill="#a8557a" d="M0 50h100v50H0z"/><circle cx="70" cy="28" r="13" fill="#fff3c9"/><path d="M0 74q25-22 50-4t50-10v40H0z" fill="#2b1640"/>`,
  ),
  // On a flat white sheet.
  "velour/p6": svg(
    300,
    200,
    `<path fill="#fff" d="M0 0h300v200H0z"/><path d="M150 40 230 100 150 160 70 100z" fill="#e0457b"/><path d="M112 100q19-32 38 0t38 0" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round"/>`,
  ),
  // Very wide.
  "long-pier/p7": svg(
    1200,
    60,
    `<path d="M0 30h1200M60 5v50M260 5v50M460 5v50M660 5v50M860 5v50M1060 5v50" stroke="#9ccaff" stroke-width="10"/>`,
  ),
  "broken/p8": "data:image/png;base64,AAAA",
};
const colors = [
  "#86e9cb",
  "#ffae74",
  "#9ccaff",
  "#ccaaff",
  "#ff9fbd",
  "#e3cf78",
];
const dj = (name, i, logo) => ({
  name,
  color: colors[i % 6],
  ...(logo && { logo }),
});
export const casts = {
  logos: [
    ["Altan", "altan/p1"],
    ["Mossfall"],
    ["Kite Hour", "kite-hour/p2"],
    ["Fliy", "fliy/p3"],
    ["Prism Aunt", "prism-aunt/p4"],
    ["Low Tide Radio"],
    ["Sunday Ferry", "sunday-ferry/p5"],
    ["Velour", "velour/p6"],
  ].map(([name, logo], i) => dj(name, i, logo)),
  names: [
    "Altan",
    "Mossfall",
    "Kite Hour",
    "Fliy",
    "Prism Aunt",
    "Low Tide Radio",
    "Sunday Ferry",
    "Velour",
  ].map((name, i) => dj(name, i)),
  extremes: [
    ["Jo"],
    ["The Midnight Harbour Society"],
    ["Wolkenkratzerfundamentgräber"],
    ["The Midnight Harbour Company", "long-pier/p7"],
    ["Ün"],
    ["DJ Extraordinarily Longname"],
    ["Broken Picture", "broken/p8"],
    ["夜の港ラジオ"],
  ].map(([name, logo], i) => dj(name, i, logo)),
};

/** Small quiet pictures of what an account brings. Solid colors only. */
const rows = [
  [18, "#2855cf", 46, 28],
  [36, "#995fff", 34, 40],
  [54, "#538bff", 50, 22],
] as const;
const waveform = [6, 13, 9, 18, 12, 22, 15, 8, 17, 11, 6];

function Playlists() {
  return rows.map(([y, cover, title, artist]) => (
    <g key={y}>
      <rect x="22" y={y - 7} width="14" height="14" rx="2.5" fill={cover} />
      <rect x="44" y={y - 5.5} width={title} height="4" rx="2" fill="#7d8ea3" />
      <rect
        x="44"
        y={y + 2}
        width={artist}
        height="3"
        rx="1.5"
        fill="#43516a"
      />
    </g>
  ));
}
function Vault() {
  return (
    <>
      <path
        transform="translate(20.5 -1) scale(3.1)"
        d="M7 19a5 5 0 0 1-.6-9.9A6 6 0 0 1 18 8.6 5.2 5.2 0 0 1 17.5 19Z"
        fill="#1f2b3b"
        stroke="#4a5d78"
        strokeWidth="0.65"
      />
      {waveform.map((height, i) => (
        <rect
          key={i}
          x={37.5 + i * 4.2}
          y={41 - height / 2}
          width="2.6"
          height={height}
          rx="1.3"
          fill={i < 5 ? "#995fff" : "#538bff"}
        />
      ))}
    </>
  );
}
function Person({ x, color }: { x: number; color: string }) {
  return (
    <g transform={`translate(${x} 36)`}>
      <circle r="17" fill="#1f2b3b" stroke="#4a5d78" strokeWidth="2" />
      <circle cy="-4.5" r="5" fill={color} />
      <path d="M-9 9.5a9 7.5 0 0 1 18 0Z" fill={color} />
    </g>
  );
}
function Friends() {
  return (
    <>
      <rect x="44" y="34.5" width="32" height="3" fill="#4a5d78" />
      <Person x={30} color="#995fff" />
      <Person x={90} color="#538bff" />
      <rect x="53" y="29" width="14" height="14" rx="2.5" fill="#e28bff" />
    </>
  );
}

const things = [
  ["Playlists", Playlists],
  ["Vault", Vault],
  ["Friends", Friends],
] as const;
export function CloudThings() {
  return (
    <ul className="cloudThings">
      {things.map(([name, Picture]) => (
        <li key={name}>
          <svg viewBox="0 0 120 72" aria-hidden="true">
            <Picture />
          </svg>
          {name}
        </li>
      ))}
    </ul>
  );
}

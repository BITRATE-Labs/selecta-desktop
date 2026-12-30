import { titleParts } from "./track-columns";
import "./track-name.css";

export function TrackName({
  song,
}: {
  song: Parameters<typeof titleParts>[0];
}) {
  const { title, detail } = titleParts(song);
  return detail ? (
    <>
      {title}
      <span className="trackVersion">{detail}</span>
    </>
  ) : (
    title
  );
}

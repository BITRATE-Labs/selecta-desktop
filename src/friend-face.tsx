import { useCircle } from "./friend-circle";
import { Avatar } from "./room-people";
import type { Role } from "./api";
import type { Known } from "./selecta-data";

/** One of the six colors a DJ without a picture can have, always the same. */
const hue = (id: string) =>
  [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 6;

export function FriendFace({ person }: { person: Known }) {
  const role = ("dj-" + (hue(person.id) + 6)) as Role;
  return (
    <Avatar person={{ name: person.name, role, profile: person.profile }} />
  );
}
/** The same picture where only the account is known. */
export function FaceOf({ id, name }: { id: string; name: string }) {
  const { circle } = useCircle();
  const person = circle?.friends.find((f) => f.id === id);
  return <FriendFace person={person ?? { id, name, about: "" }} />;
}

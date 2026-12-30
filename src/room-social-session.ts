import { issue } from "./api";
import { RoomContacts } from "./room-contact";

export const contacts = new RoomContacts((change) =>
  issue("manage", { change }),
);

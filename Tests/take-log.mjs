import fs from "node:fs";
import { gunzipSync } from "node:zlib";

/** The text of a recording's log. `file` names it without .gz. Older versions
 *  did not compress it. */
export const logText = (file) =>
  fs.existsSync(file + ".gz")
    ? gunzipSync(fs.readFileSync(file + ".gz")).toString("utf8")
    : fs.readFileSync(file, "utf8");

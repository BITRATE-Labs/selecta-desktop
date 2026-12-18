import { readFileSync } from "node:fs";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
if (typeof version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version))
  throw new Error("Expected a three-part release version");
export const buildRoot = "outputs/v" + version;

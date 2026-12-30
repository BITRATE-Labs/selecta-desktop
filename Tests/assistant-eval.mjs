// Compare two local "Copy eval" exports. No network, model key or desktop required.
import { readFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { grade } from "../src/assistant/eval.ts";
import { scoreSet } from "./assistant-score.mjs";

function read(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
const [first, second, third] = process.argv.slice(2);
if (first === "--set" && second && third) {
  const [proposed, performed] = [read(second), read(third)].map((data) =>
    data?.version === 1 ? data.observed?.trackIds : data,
  );
  if (
    ![proposed, performed].every(
      (row) =>
        Array.isArray(row) &&
        row.length > 0 &&
        row.length <= 2000 &&
        row.every((id) => typeof id === "string" && id),
    )
  )
    throw Error("Use two nonempty arrays of file IDs.");
  console.log(JSON.stringify(scoreSet(proposed, performed), null, 2));
} else if (first && second && !third) {
  const reference = read(first),
    actual = read(second);
  if (
    reference.version !== 1 ||
    actual.version !== 1 ||
    !reference.question ||
    reference.question !== actual.question
  )
    throw Error("Use exports of the same question.");
  const expected = reference.expected;
  if (
    !expected?.tools?.length &&
    !expected?.forbidden?.length &&
    !expected?.minimumCards &&
    !expected?.minimumActions &&
    !expected?.minimumReviews &&
    !expected?.actionIncludes?.length &&
    !expected?.requiredTracks?.length &&
    !expected?.includes?.length &&
    !expected?.maximumSteps &&
    !expected?.noChanges
  )
    throw Error(
      "Describe the expected outcome before grading a missed response.",
    );
  const failures = grade(actual.observed, expected);
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else console.log("The response met the saved expectations.");
} else
  throw Error(
    "Pass a reference and a new response, or --set followed by two ordered lists of IDs.",
  );

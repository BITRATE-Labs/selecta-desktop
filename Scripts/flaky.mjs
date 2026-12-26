// List every test that needed a retry in a nextest JUnit report, as warnings
// and in the summary of the GitHub run. A retried test is never silent.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const attribute = (tag, name) =>
  (tag.match(new RegExp("\\s" + name + '="([^"]*)"'))?.[1] ?? "?")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

export function retried(xml) {
  const cases =
    xml.match(/<testcase\b[^>]*?(?:\/>|>[\s\S]*?<\/testcase>)/g) ?? [];
  return cases.flatMap((test) => {
    // Captured output is escaped, so these can only be real elements.
    const flaky = test.match(/<flaky(Failure|Error)\b/g)?.length ?? 0;
    const again = test.match(/<rerun(Failure|Error)\b/g)?.length ?? 0;
    if (!flaky && !again) return [];
    return {
      name: attribute(test, "classname") + " " + attribute(test, "name"),
      result: flaky
        ? "passed on try " + (flaky + 1)
        : "failed " + (again + 1) + " times",
    };
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [file] = process.argv.slice(2);
  const say = (text) => {
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
  };
  if (!existsSync(file))
    say("No test report was written, so retries are unknown.");
  else {
    const list = retried(readFileSync(file, "utf8"));
    say(
      list.length ? "### Tests that needed a retry" : "No test needed a retry.",
    );
    for (const { name, result } of list) {
      console.log("::warning title=Retried test::" + name + " " + result);
      say("- `" + name + "` " + result);
    }
  }
}

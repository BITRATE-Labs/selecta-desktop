// Only a deployment can add a WHIP destination to connect-src. Credentials
// are entered separately and never embedded in the public client bundle.
export function whipOrigin(value?: string) {
  if (!value) return "";
  const problem = Error(
    "Use a public HTTPS WHIP URL without credentials, query, fragment or wildcard.",
  );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw problem;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.includes("*") ||
    url.username ||
    url.password ||
    /[?#*\\\s]/.test(value) ||
    !/^https:\/\/[^/@]+(?:\/|$)/i.test(value)
  )
    throw problem;
  return url.origin + " ";
}

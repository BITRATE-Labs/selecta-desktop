type Lease = { url: string; release: () => void };
type Acquire = (name: string) => Promise<Lease | undefined>;
let acquire: Acquire | undefined;

/** Browser projects keep the media in this browser. Only the desktop has a Stage server. */
export function installVisualMedia(load: Acquire) {
  acquire = load;
  return () => {
    if (acquire === load) acquire = undefined;
  };
}

export const browserVisualMedia = () => !!acquire;
export const isVisualImage = (name: string) =>
  typeof name === "string" &&
  /^[a-z0-9-]{1,40}\.(?:png|webp|jpe?g)$/.test(name);

export function isVisualClip(name: string, allowMP4 = browserVisualMedia()) {
  if (typeof name !== "string") return false;
  const ext = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,73}\.(webm|mp4)$/.exec(name)?.[1];
  return ext === "webm" || (allowMP4 === true && ext === "mp4");
}

export const validMedia = (name: string) =>
  isVisualImage(name) || isVisualClip(name);

function previewName(name: string, logo: boolean) {
  if (!logo) return validMedia(name);
  return (
    isVisualImage(name) || (!acquire && /^[a-z0-9-]{1,40}\.svg$/.test(name))
  );
}

function stagePreview(name: string, base: string) {
  // Match the Stage address issued by the desktop. An empty base must never
  // turn a local filename into a relative request to the page's origin.
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{32}\/$/i.test(base)) return;
  return (
    base + (isVisualClip(name) ? "media/" : "image/") + encodeURIComponent(name)
  );
}

/** Each mounted preview owns one reference. A late read still needs releasing. */
export function visualPreview(
  name: string,
  base: string,
  logo: boolean,
  show: (url: string | undefined) => void,
) {
  const load = acquire;
  if (!previewName(name, logo)) {
    show(undefined);
    return;
  }
  if (!load) {
    show(stagePreview(name, base));
    return;
  }
  let closed = false;
  let current: Lease | undefined;
  void load(name).then(
    (lease) => {
      if (closed) return lease?.release();
      if (!lease?.url.startsWith("blob:")) {
        lease?.release();
        return show(undefined);
      }
      current = lease;
      show(lease.url);
    },
    () => {
      if (!closed) show(undefined);
    },
  );
  return () => {
    closed = true;
    current?.release();
    current = undefined;
  };
}

/** Files are copied once. No object URL, file handle or path is persisted. */
const types = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
  webm: "video/webm",
  mp4: "video/mp4",
};
type Format = keyof typeof types;
export type Asset = { stem: string; extension: Format; blob: Blob };

export function storedBlob(name: string, file: unknown) {
  const ext = name.slice(name.lastIndexOf(".") + 1) as Format;
  if (file instanceof Blob && ext !== "svg" && file.type === types[ext])
    return file;
}

export function pickVisualFiles(logo: boolean): Promise<File[]> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = logo ? ".png,.webp,.svg" : ".png,.jpg,.jpeg,.webp,.webm,.mp4";
  input.multiple = !logo;
  input.hidden = true;
  document.body.append(input);
  return new Promise<File[]>((resolve) => {
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  }).finally(() => input.remove());
}

function format(file: File, logo: boolean): Format {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!file.size) throw Error("Choose a file that is not empty.");
  if (logo) {
    if (!["png", "webp", "svg"].includes(extension))
      throw Error("Choose a PNG, WebP or SVG logo.");
    if (file.size > (extension === "svg" ? 2 : 16) * 1024 * 1024)
      throw Error("Choose a logo under 16 MB, or 2 MB for SVG.");
  } else if (!Object.hasOwn(types, extension) || extension === "svg") {
    throw Error("Choose a PNG, JPEG, WebP, WebM or MP4 file.");
  }
  return extension as Format;
}

function matchesHeader(bytes: Uint8Array, ext: Format) {
  if (bytes.length < 12) return false;
  const text = String.fromCharCode(...bytes);
  switch (ext) {
    case "webm":
      return text.startsWith("\x1a\x45\xdf\xa3");
    case "mp4":
      return text.slice(4, 8) === "ftyp";
    case "png":
      return text.startsWith("\x89PNG\r\n\x1a\n");
    case "webp":
      return text.startsWith("RIFF") && text.slice(8, 12) === "WEBP";
    default:
      return text.startsWith("\xff\xd8\xff");
  }
}

async function staticLogo(file: File) {
  const text = (await file.text()).replace(/^\s*<\?xml\s[^?]*\?>/i, "");
  // Decode as an isolated image. Never attach user markup to a document.
  const active =
    /<\s*(?:[\w.-]+:)?(?:script|image|feimage|iframe|foreignobject|embed|object|animate\w*|set|audio|video)\b/i;
  const external = /(?:href|src)\s*=\s*["'](?!#)|@import|url\s*\(/i;
  const internal = /url\(\s*["']?#[\w.-]+["']?\s*\)/gi;
  if (
    !/<svg[\s>]/i.test(text) ||
    /<\?|<!\s*(?:doctype|entity)|\son\w+\s*=|\\|&#/i.test(text) ||
    active.test(text) ||
    external.test(text.replace(internal, ""))
  )
    throw Error("Choose a self-contained SVG logo or save it as PNG.");
}

async function rasterLogo(image: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const scale = 2048 / Math.max(image.naturalWidth, image.naturalHeight);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const drawer = canvas.getContext("2d");
  if (!drawer) throw Error("Cannot draw the logo. Choose a PNG.");
  drawer.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (png) =>
        png
          ? resolve(png)
          : reject(Error("Cannot save the logo. Choose a PNG.")),
      "image/png",
    ),
  );
}

function checkVideo(url: string, type: string) {
  const video = document.createElement("video");
  const unsupported = Error(
    "This browser cannot play the video. Try an H.264 MP4 or WebM.",
  );
  if (!video.canPlayType(type)) throw unsupported;
  // A readable container alone does not mean the browser decodes the video.
  video.preload = "auto";
  video.muted = true;
  let timeout: number;
  return new Promise<void>((resolve, reject) => {
    timeout = window.setTimeout(() => reject(unsupported), 15000);
    video.onloadeddata = () => {
      if (video.videoWidth && video.videoHeight) resolve();
      else reject(unsupported);
    };
    video.onerror = () => reject(unsupported);
    video.src = url;
  }).finally(() => {
    window.clearTimeout(timeout);
    video.onerror = video.onloadeddata = null;
    video.removeAttribute("src");
    video.load();
  });
}

async function decode(blob: Blob, logo: boolean) {
  const url = URL.createObjectURL(blob);
  try {
    if (blob.type.startsWith("video/")) {
      await checkVideo(url, blob.type);
      return blob;
    }
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: w, naturalHeight: h } = image;
    if (!w || !h) throw Error("Choose a readable image.");
    if (
      logo &&
      (Math.min(w, h) < 16 || Math.max(w, h) > 12000 || w * h > 64000000)
    )
      throw Error("Choose a logo between 16 pixels and 64 megapixels.");
    return blob.type === types.svg ? await rasterLogo(image) : blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareAsset(
  file: File,
  logo: boolean,
  probe = decode,
): Promise<Asset> {
  const ext = format(file, logo);
  if (ext === "svg") await staticLogo(file);
  else if (
    !matchesHeader(new Uint8Array(await file.slice(0, 12).arrayBuffer()), ext)
  )
    throw Error("The file contents do not match the selected media format.");
  const blob = await probe(file.slice(0, file.size, types[ext]), logo);
  const extension = ext === "svg" ? "png" : ext;
  if (blob.type !== types[extension])
    throw Error("Cannot save the selected media.");
  const stem =
    file.name
      .replace(/\.[^.]*$/, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join("-") || "media";
  return { stem, extension, blob };
}

export function assetName(asset: Asset, taken: Set<string>) {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : "-" + n;
    const name =
      asset.stem.slice(0, 40 - suffix.length) + suffix + "." + asset.extension;
    if (!taken.has(name)) return name;
  }
}

type Resource = { url: Promise<string | undefined>; users: number };

// Multiple visible tiles and renderers may need the same clip at once.
export function mediaLeases(read: (name: string) => Promise<Blob | undefined>) {
  const active = new Map<string, Resource>();
  return async (name: string) => {
    const entry = active.get(name) ?? {
      url: read(name).then((blob) => blob && URL.createObjectURL(blob)),
      users: 0,
    };
    active.set(name, entry);
    entry.users++;
    let url: string | undefined;
    try {
      url = await entry.url;
    } finally {
      if (!url && active.get(name) === entry) active.delete(name);
    }
    if (!url) return;
    let held = true;
    return {
      url,
      release() {
        if (!held) return;
        held = false;
        if (--entry.users) return;
        active.delete(name);
        URL.revokeObjectURL(url);
      },
    };
  };
}

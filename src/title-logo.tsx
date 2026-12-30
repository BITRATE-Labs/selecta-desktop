import { localStorage } from "./window-storage.ts";
import { useRef, useState, useSyncExternalStore } from "react";
import { Logo } from "./widgets";
import { complain } from "./api";

const logoKey = "selecta.titleLogo";
const event = "title-logo-changed";

function read() {
  try {
    const value = localStorage.getItem(logoKey);
    return value?.startsWith("data:image/png;base64,") ? value : null;
  } catch {
    return null;
  }
}

function subscribe(changed: () => void) {
  window.addEventListener(event, changed);
  return () => window.removeEventListener(event, changed);
}

function store(image?: string) {
  if (image) localStorage.setItem(logoKey, image);
  else localStorage.removeItem(logoKey);
  window.dispatchEvent(new Event(event));
}

// Keep only an icon-sized raster on this device. It does not belong in
// settings snapshots, user profiles, room messages or stage output.
async function icon(file: File) {
  if (
    !["image/png", "image/webp", "image/jpeg"].includes(file.type) ||
    file.size > 12 * 1024 * 1024
  )
    throw Error("Choose a PNG, JPEG or WebP image under 12 MB.");
  const source = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 160 / source.width, 136 / source.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("Could not resize the image.");
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    source.close();
  }
}

export function TitleLogo() {
  const image = useSyncExternalStore(subscribe, read);
  const [failed, fail] = useState<string>();
  return image && image !== failed ? (
    <img
      className="logo titleImage"
      src={image}
      alt=""
      draggable={false}
      onError={() => fail(image)}
    />
  ) : (
    <Logo live />
  );
}

export function LogoChoice() {
  const image = useSyncExternalStore(subscribe, read);
  const file = useRef<HTMLInputElement>(null);
  const [busy, set] = useState(false);
  async function change(next?: File) {
    set(true);
    try {
      store(next ? await icon(next) : undefined);
    } catch (error) {
      complain(error);
    } finally {
      set(false);
    }
  }
  return (
    <div className="logoChoice">
      <div>
        <strong>Window logo</strong>
        <small>On this device only</small>
      </div>
      {image ? (
        <img alt="" className="logo titleImage" src={image} />
      ) : (
        <Logo />
      )}
      <input
        ref={file}
        type="file"
        hidden
        aria-label="Logo image"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const selected = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (selected) void change(selected);
        }}
      />
      <button disabled={busy} onClick={() => file.current?.click()}>
        {image ? "Change…" : "Choose image…"}
      </button>
      {image && (
        <button disabled={busy} onClick={() => void change()}>
          Remove
        </button>
      )}
    </div>
  );
}

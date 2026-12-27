import { isName, type Local, type Preview } from "./selecta-data";

type Save = {
  preview?: Preview;
  name: string;
  job?: string;
  saved: string;
  existing?: Local;
  difference?: { same: boolean; added: number; removed: number };
  confirming: boolean;
  stale: boolean;
  save: () => void;
  rename: (name: string) => void;
  confirm: (on: boolean) => void;
};

function SaveButton({
  name,
  job,
  existing,
  difference,
  stale,
  save,
  rename,
  preview,
}: Save) {
  if (!preview) return null;
  const n = preview.ids.length;
  return (
    <div className="selSave">
      <label>
        Local playlist name
        <input
          data-id="selecta-name"
          value={name}
          disabled={!!job}
          autoComplete="off"
          onChange={(e) => {
            rename(e.target.value);
          }}
        />
      </label>
      <button
        className="primary"
        disabled={
          !!job ||
          stale ||
          !isName(name) ||
          !preview.ids.length ||
          difference?.same
        }
        data-id="selecta-save"
        onClick={save}
      >
        {job === "save"
          ? "Checking…"
          : difference?.same
            ? "Up to date"
            : existing
              ? "Review replacement"
              : "Save " + (n + (n === 1 ? " track" : " tracks"))}
      </button>
    </div>
  );
}

export function PlaylistSave(props: Save) {
  const {
    preview,
    name,
    saved,
    existing,
    difference,
    confirming,
    save,
    confirm,
  } = props;
  return (
    <>
      {preview && preview.ids.length > 0 && !saved && !confirming && (
        <SaveButton {...props} />
      )}
      {preview && !isName(name) && <small>1 to 120 characters</small>}
      {confirming && existing && difference && (
        <div className="selConfirm" role="status">
          <div>
            <b>Replace “{existing.name}” on this computer?</b>
            <p>
              {difference.added || difference.removed
                ? difference.added +
                  " added · " +
                  difference.removed +
                  " removed"
                : "The order will change."}
            </p>
          </div>
          <button data-id="selecta-confirm" onClick={save}>
            Replace
          </button>
          <button className="bare" onClick={() => confirm(false)}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

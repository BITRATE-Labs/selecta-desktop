"""Optional developer check of the desktop bridge. No music paths in its report."""
from pathlib import Path
import os, shutil, json, tempfile, subprocess, sys, time

def compare_beats(library,stage,grids):
    # Compare Rust's bounded first-beat reader with an independent full tag parse.
    # Only a few small analysis files are copied. No original music is opened.
    import warnings, logging
    warnings.simplefilter("ignore")
    logging.disable(logging.CRITICAL)
    from pyrekordbox import AnlzFile
    want={}
    for k,ref in grids.items():
        if ":" in ref or ".." in ref or ref.startswith(("/", "\\")): continue
        src=library/"share"/ref
        if not src.is_file() or src.suffix.upper()!=".DAT": continue
        dest=stage/"share"/ref
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(src,dest)
        grid=AnlzFile.parse_file(dest).get_tag("PQTZ")
        if grid and grid.content.entries:
            first=grid.content.entries[0]
            if 3000<=first.tempo<=36000 and 1<=first.beat<=4:
                want[k]=[first.beat,first.tempo,first.time]
        if len(want)>=96:break
    assert want
    (stage/"expected.json").write_text(json.dumps(want),encoding="utf8")
    subprocess.run(["cargo","test","--locked","--offline","-p","selecta-desktop","--target-dir","target/verify","--bin","selecta-desktop","compare_grid_sample","--","--ignored","--nocapture"],env=dict(os.environ,SELECTA_DESKTOP_GRID_SAMPLE=str(stage)),check=True)

def main():
    library=Path(os.environ["APPDATA"])/"Pioneer"/"rekordbox"
    def state():
        return {p.name:(p.stat().st_size,p.stat().st_mtime_ns)
                for p in [library/n for n in ("master.db","master.db-wal","master.db-shm")] if p.is_file()}
    stamps=state()
    assert "master.db" in stamps
    reader=Path(sys.argv[1]).resolve(strict=True)
    command=[str(reader)] if reader.suffix==".exe" else [sys.executable,"-B",str(reader)]
    start=time.monotonic()
    with tempfile.TemporaryDirectory(dir="work",prefix="selecta-library-") as root:
        stage=Path(root).resolve()
        for name in stamps:
            shutil.copyfile(library/name,stage/name)
        assert stamps==state()
        subprocess.run([*command,str(stage)],check=True,timeout=160)
        shelf=json.loads((stage/"library.json").read_text(encoding="utf8"))
        assert shelf["schema"]==1
        tracks=shelf["items"]
        lists=shelf["lists"]
        assert all(t in tracks for p in lists for t in p["ids"])
        assert all(t.get("issue") or Path(t["fields"]["Location"]).is_absolute() for t in tracks.values())
        grids = shelf["analysis"]
        assert all(k in tracks for k in grids)
        assert all(":" not in p and ".." not in p.split("/") and not p.startswith("/") for p in grids.values())
        present = [library/"share"/v for v in grids.values() if Path(v).name.lower().startswith("anlz")]
        print(json.dumps(dict(records=len(tracks), references=sum(len(p["ids"]) for p in lists),
                local_grids=sum(p.is_file() for p in present), grid_refs=len(grids),
                playlists=len(lists),folders=shelf["folders"], missing_refs=shelf["skipped_refs"],
                without_local_path=sum(bool(x.get("issue")) for x in tracks.values()),
                cues=sum(len(t.get("cues",[])) for t in tracks.values()),
                bytes=(stage/"library.json").stat().st_size, seconds=round(time.monotonic()-start,2))))
        if "--grids" in sys.argv[2:]: compare_beats(library,stage,grids)
        if "--beatport" in sys.argv[2:] or "--possible-copies" in sys.argv[2:]:
            subprocess.run(["cargo","test","--locked","--offline","-p","selecta-desktop",
                    "--target-dir","target/verify","--bin","selecta-desktop",
                    "local_beatport_inventory","--","--ignored","--nocapture"],
                    env=dict(os.environ,SELECTA_DESKTOP_CATALOG_SAMPLE=str(stage),**({"SELECTA_DESKTOP_CATALOG_OPTIONS":"1"} if "--possible-copies" in sys.argv[2:] else {})),check=True)
    print("Original timestamps and sizes unchanged",stamps==state())
    assert stamps==state() and not stage.exists()
if __name__=="__main__":
    main()

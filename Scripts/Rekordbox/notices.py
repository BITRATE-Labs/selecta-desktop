"""Bundle attribution for the local bridge and its build environment."""
from importlib import metadata
from pathlib import Path
import sys

def write(dest):
    listing=Path(__file__).with_name("requirements.txt")
    zen=Path(sys.base_prefix)/"LICENSE.txt"
    with dest.open("w",encoding="utf8") as notes:
        print("LibraryReader for Selecta\n",file=notes)
        print("This local companion uses independent software. PyInstaller and some packages below are build tools.",file=notes)
        print("Python",sys.version.split()[0],"https://www.python.org/\n",zen.read_text(encoding="utf8",errors="replace"),file=notes)
        for requirement in listing.read_text().splitlines():
            name,version=requirement.split("==")
            package=metadata.distribution(name)
            if package.version!=version:
                raise RuntimeError("Unexpected version for "+name)
            print("\n\n"+requirement+" https://pypi.org/project/"+name+"/"+version+"/",file=notes)
            found=0
            for path in package.files or []:
                if ".dist-info/" in str(path) and any(term in str(path).upper() for term in ("LICENSE","COPYING","NOTICE","AUTHORS")):
                    print("\n"+str(path),file=notes)
                    print(path.locate().read_text(encoding="utf8",errors="replace"),file=notes)
                    found+=1
            if not found:
                raise RuntimeError("Missing license for "+name)
if __name__=="__main__":
    write(Path(sys.argv[1]))

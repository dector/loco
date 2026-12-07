#!/usr/bin/env python3
"""Create a portable native-only install bundle; no web UI or server."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

source = Path(__file__).resolve().parent
root = source.parent
output = root / "dist/herdr-focus-view.zip"
files = ["install.py", "README.md", "layouts/focus-view.json", "mods/focus-view/mod.json", "mods/focus-view/main.js", "mods/focus-view/model.js", "mods/focus-view/fold-label.js"]
files += [str(path.relative_to(source)) for path in sorted((source / "mods/focus-view/icons").iterdir()) if path.is_file()]
files += [str(path.relative_to(source)) for path in sorted((source / "mods/focus-view/fonts").iterdir()) if path.is_file()]
output.parent.mkdir(exist_ok=True)
with ZipFile(output, "w", ZIP_DEFLATED) as bundle:
    for name in files:
        bundle.write(source / name, "herdr-focus-view/" + name)
print(output)

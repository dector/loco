#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = []
# ///
"""Install the personal Focus View mod/layout on the machine running Herdr."""
import argparse
import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def install(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app")), help="Herdr app home, not its executable directory")
    parser.add_argument("--update", action="store_true", help="Back up and replace an existing focus-view mod; preserve its saved layout")
    parser.add_argument("--skip-check", action="store_true", help="Explicitly skip native validation (not recommended)")
    args = parser.parse_args(argv)
    source = Path(__file__).resolve().parent
    home = args.home.expanduser().resolve()
    destination = home / "mods/focus-view"
    layout = home / "layouts/focus-view.json"
    if destination.is_symlink() or layout.is_symlink():
        parser.error("Refusing to replace a symlinked mod or layout")
    if destination.exists() and not args.update:
        parser.error("focus-view already exists; use --update to back up its code and preserve its layout")
    if layout.exists():
        try:
            existing = json.loads(layout.read_text())
        except (ValueError, OSError) as error:
            parser.error(f"Cannot validate the existing focus-view layout; left untouched: {error}")
        if not isinstance(existing, dict) or existing.get("id") != "herdr-focus-root":
            parser.error("An unrelated focus-view.json already exists; rename it before installing. Nothing was changed.")
    binary = shutil.which("herdr-app")
    if not binary and not args.skip_check:
        parser.error("herdr-app is not on PATH. Run this on your Herdr desktop machine, or explicitly use --skip-check")
    # Parse the shipped layout before touching the destination.
    json.loads((source / "layouts/focus-view.json").read_text())
    with tempfile.TemporaryDirectory(prefix="herdr-focus-check-") as temporary:
        staged = Path(temporary) / "focus-view"
        shutil.copytree(source / "mods/focus-view", staged)
        if not args.skip_check:
            result = subprocess.run([binary, "check", str(staged)], env={**os.environ, "HERDR_APP_HOME": str(home)})
            if result.returncode:
                raise SystemExit("Native mod check failed; nothing was installed.")
        else:
            print("WARNING: native mod check skipped.")
        backup = None
        if destination.exists():
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            backup = home / "focus-view-backups" / stamp / "focus-view"
            backup.parent.mkdir(parents=True, exist_ok=False)
            shutil.copytree(destination, backup)
        destination.parent.mkdir(parents=True, exist_ok=True)
        # Stage BOTH artifacts before replacing code, and retain the previous
        # directory until the layout commit succeeds so any failure can roll back.
        with tempfile.TemporaryDirectory(prefix=".focus-view-install-", dir=destination.parent) as sibling:
            ready = Path(sibling) / "focus-view"
            previous = Path(sibling) / "previous"
            temporary_layout = None
            installed_code = False
            try:
                shutil.copytree(source / "mods/focus-view", ready)
                if not layout.exists():
                    layout.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile(mode="w", dir=layout.parent, prefix=".focus-view-", delete=False) as file:
                        temporary_layout = Path(file.name)
                        file.write((source / "layouts/focus-view.json").read_text())
                if destination.exists():
                    destination.rename(previous)
                ready.rename(destination)
                installed_code = True
                if temporary_layout is not None:
                    if layout.exists():
                        raise FileExistsError("A layout appeared during installation; refusing to overwrite it")
                    temporary_layout.replace(layout)
                    temporary_layout = None
                else:
                    print("Preserved your existing focus-view layout and assignments.")
            except BaseException:
                if installed_code:
                    shutil.rmtree(destination)
                if previous.exists():
                    previous.rename(destination)
                raise
            finally:
                if temporary_layout is not None and temporary_layout.exists():
                    temporary_layout.unlink()
        if backup:
            print("Previous mod backed up to:", backup)
    print("Installed:", destination)
    print("Layout:", layout)
    print("In Herdr: open the command palette and select 'Focus View: open cross-space terminal board'.")
    print("Or run: herdr-app do layout.switch '{\"name\":\"focus-view\"}'")


if __name__ == "__main__":
    install()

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
    parser.add_argument("--update", action="store_true", help=argparse.SUPPRESS)  # Backward-compatible; updates are automatic.
    parser.add_argument("--skip-check", action="store_true", help="Explicitly skip native validation (not recommended)")
    shortcuts = parser.add_mutually_exclusive_group()
    shortcuts.add_argument("--shortcut", action="store_true", help="Require Ctrl+Alt+Shift+O installation (default when keys.json exists)")
    shortcuts.add_argument("--no-shortcut", action="store_true", help="Leave personal key bindings untouched")
    args = parser.parse_args(argv)
    source = Path(__file__).resolve().parent
    home = args.home.expanduser().resolve()
    destination = home / "mods/focus-view"
    layout = home / "layouts/focus-view.json"
    if destination.is_symlink() or layout.is_symlink():
        parser.error("Refusing to replace a symlinked mod or layout")
    layout_text = None
    original_layout = None
    if layout.exists():
        try:
            original_layout = layout.read_text()
            existing = json.loads(original_layout)
        except (ValueError, OSError) as error:
            parser.error(f"Cannot validate the existing focus-view layout; left untouched: {error}")
        if not isinstance(existing, dict) or existing.get("id") != "herdr-focus-root":
            parser.error("An unrelated focus-view.json already exists; rename it before installing. Nothing was changed.")
        def upgrade(node):
            if not isinstance(node, dict):
                return False
            children = node.get("children", [])
            changed = False
            if node.get("type") == "column" and str(node.get("id", "")).startswith("fv-cell-") and children:
                header = next((child for child in children
                               if isinstance(child, dict)
                               and child.get("content", {}).get("mod") == "focus-view"
                               and child["content"].get("props", {}).get("role") == "cell"
                               and child["content"]["props"].get("cell") == node["id"]), None)
                if header is not None:
                    if node.get("radius") != 4:
                        node["radius"] = 4
                        changed = True
                    if header.get("size", {}).get("px") in (28, 36):
                        header["size"] = {"px": 22}
                        changed = True
                    # Move the existing header, retaining names, assignments and
                    # sizes rather than rebuilding the saved cell.
                    if len(children) == 2 and children[0] is header:
                        children.reverse()
                        changed = True
                    focus = node.setdefault("focus", {})
                    border = {"width": 2, "color": "#a68b55"}
                    idle_border = {"width": 2, "color": "border"}
                    if focus.get("border") != border or node.get("border") != idle_border:
                        focus["border"] = border
                        node["border"] = idle_border
                        changed = True
            for child in children:
                changed = upgrade(child) or changed
            return changed
        if upgrade(existing):
            layout_text = json.dumps(existing, indent=2) + "\n"
    keys_path = home / "keys.json"
    keys_text = None
    if not args.no_shortcut and (args.shortcut or keys_path.exists()):
        if keys_path.is_symlink():
            parser.error("Refusing to edit symlinked keys.json")
        if not keys_path.exists():
            parser.error("Start Herdr once to create keys.json before using --shortcut; default shortcuts must be preserved")
        try:
            keys = json.loads(keys_path.read_text())
            if not isinstance(keys, dict) or not isinstance(keys.get("global", {}), dict):
                raise ValueError("expected an object with a global bindings object")
            bindings = keys.setdefault("global", {})
            chord = "ctrl-alt-shift-o"
            action = "mod.open:focus-view"
            if chord in bindings and bindings[chord] != action:
                parser.error(f"{chord} already has a binding; keys.json was left untouched")
            context = keys.setdefault("layout:focus-view", {})
            if not isinstance(context, dict):
                raise ValueError("expected layout:focus-view bindings to be an object")
            leave_action = "focus-view.leave"
            if chord in context and context[chord] != leave_action:
                parser.error(f"{chord} already has a Focus View binding; keys.json was left untouched")
            zoom_chord = "ctrl-alt-f"
            zoom_action = "focus-view.toggle-zoom"
            if zoom_chord in context and context[zoom_chord] != zoom_action:
                parser.error(f"{zoom_chord} already has a Focus View binding; keys.json was left untouched")
            # Retire only our old bindings; preserve user-owned bracket shortcuts.
            for key, binding in {"alt-[": "focus-view.tab-prev", "alt-]": "focus-view.tab-next"}.items():
                if context.get(key) == binding:
                    del context[key]
            # Retire our previous action-dialog shortcuts, not user overrides.
            for key in ("ctrl-alt-shift-,", "ctrl-alt-<", "ctrl-alt-shift-<"):
                if context.get(key) == "focus-view.actions":
                    del context[key]
            tab_bindings = {
                "alt-,": "focus-view.tab-prev", "alt-.": "focus-view.tab-next",
                "ctrl-alt-.": "focus-view.toggle-overview",
                "ctrl-alt-,": "focus-view.actions",
            }
            for key, binding in tab_bindings.items():
                if key in context and context[key] != binding:
                    parser.error(f"{key} already has a Focus View binding; keys.json was left untouched")
            context.update(tab_bindings)
            bindings[chord] = action
            context[chord] = leave_action
            context[zoom_chord] = zoom_action
            navigation = {
                f"pane.go:{direction}": f"focus-view.go:{direction}"
                for direction in ("left", "right", "up", "down")
            }
            # Layout bindings take precedence, including custom/non-navigation
            # overrides. Only remap effective native navigation shortcuts here;
            # global bindings and every other context remain untouched.
            for key, binding in {**bindings, **context}.items():
                if isinstance(binding, str) and binding in navigation:
                    context[key] = navigation[binding]
            keys_text = json.dumps(keys, indent=2) + "\n"
        except (ValueError, OSError) as error:
            parser.error(f"Cannot update keys.json; left untouched: {error}")
    elif not args.no_shortcut:
        print("WARNING: Shortcut not installed: start Herdr once, then rerun uv run native/install.py.")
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
                if not layout.exists() or layout_text is not None:
                    layout.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile(mode="w", dir=layout.parent, prefix=".focus-view-", delete=False) as file:
                        temporary_layout = Path(file.name)
                        file.write(layout_text if layout_text is not None else (source / "layouts/focus-view.json").read_text())
                if destination.exists():
                    destination.rename(previous)
                ready.rename(destination)
                installed_code = True
                if temporary_layout is not None:
                    if original_layout is None and layout.exists():
                        raise FileExistsError("A layout appeared during installation; refusing to overwrite it")
                    if original_layout is not None:
                        if layout.read_text() != original_layout:
                            raise FileExistsError("Layout changed during installation; refusing to overwrite it")
                        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
                        backup_layout = home / "focus-view-backups" / stamp / "focus-view.json"
                        backup_layout.parent.mkdir(parents=True, exist_ok=False)
                        backup_layout.write_text(original_layout)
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
    if keys_text is not None:
        # Atomic replacement; retain the person's complete previous key map.
        if keys_path.exists():
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            backup_keys = home / "focus-view-backups" / stamp / "keys.json"
            backup_keys.parent.mkdir(parents=True, exist_ok=False)
            shutil.copyfile(keys_path, backup_keys)
        temporary_keys = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", dir=home, prefix=".focus-view-keys-", delete=False) as file:
                temporary_keys = Path(file.name)
                file.write(keys_text)
            temporary_keys.replace(keys_path)
        finally:
            if temporary_keys is not None and temporary_keys.exists():
                temporary_keys.unlink()
        print("Shortcut: Ctrl+Alt+Shift+O opens Focus View; inside it, returns to the previous layout.")
    print("Installed:", destination)
    print("Layout:", layout)
    print("In Herdr: open the command palette and select 'Focus View: open cross-space terminal board'.")
    print("Or run: herdr-app do layout.switch '{\"name\":\"focus-view\"}'")


if __name__ == "__main__":
    install()

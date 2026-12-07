#!/usr/bin/env python3
"""Exercise every native view branch with Herdr's real eager-element checker.

This is not a GPU interaction test. Fixtures only supply data to view branches;
all GPUI elements and Input components are materialized by the actual binary.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
binary = os.environ.get("HERDR_APP_BIN") or shutil.which("herdr-app")
if not binary:
    raise SystemExit("Set HERDR_APP_BIN or put herdr-app on PATH.")
roles = ["launch", "toolbar", "toolbar-panel", "cell", "empty", "picker", "picker-empty", "actions", "actions-tabs", "actions-cell", "actions-move", "actions-close", "layout-overview", "layout-overview-nested", "layout-overview-unselected", "grid", "cell-menu", "rename", "cell-hover", "cell-folded", "cell-folded-column", "zoom-footer", "status-working", "status-blocked", "status-done", "status-idle"]
with tempfile.TemporaryDirectory(prefix="herdr-focus-roles-") as temporary:
    for role in roles:
        folder = Path(temporary) / role
        folder.mkdir()
        for name in ("main.js", "model.js", "fold-label.js", "mod.json"):
            shutil.copyfile(root / "native/mods/focus-view" / name, folder / ("view.js" if name == "main.js" else name))
        shutil.copytree(root / "native/mods/focus-view/fonts", folder / "fonts")
        options = {"role": "picker" if role == "picker-empty" else "cell" if role.startswith("cell-folded") or role == "cell-hover" or role.startswith("status-") else "actions" if role.startswith("actions-") else "layout-overview" if role.startswith("layout-overview") else role}
        fixture = '''
import FocusView from "./view.js";
import { createLayout, cells, selection, addTab, splitCell, toggleFoldCell } from "./model.js";
import { foldLabelSvg } from "./fold-label.js";
const selected = {terminal:"fixture/t7",tabId:"tab-1",tabName:"Feature",spaceName:"Project",machine:"fixture"};
export default class CheckedFocusView extends FocusView {
  init(p, cx) {
    this.fixture = createLayout(2, 1, [selected]);
    this.fixture = addTab(this.fixture, cells(this.fixture)[0].id, {...selected, terminal: "fixture/t8"});
    FOLD_SETUP
    super.init(p, cx);
    if (FOLDED) this.loadFoldLabel = title => ({...foldLabelSvg(title), path: "fold-label.svg", ready: true});
    ACTION_SETUP
    this.headerHovered = HOVERED;
    this.error = "Fixture: error messages must render safely";
  }
  options() { return {...OPTIONS, cell: this.fixture ? cells(this.fixture)[0].id : "missing"}; }
  current() { return this.fixture; }
  terminalStatus(terminal) { return STATUS ?? super.terminalStatus(terminal); }
  entries() { return ENTRIES; }
  previewLines() { return this.options().role === "picker" && this.entries().length ? ["$ agent --resume", "Working on workspace navigation…", "", "  tests: passing"] : null; }
}
'''
        entries = [] if role == "picker-empty" else [
            {"space": {"name": "Project", "machine": "fixture"}, "tab": {"name": "Feature"}, "choice": {"terminal": "fixture/t7", "title": "Agent", "cwd": "/repo", "unavailable": False}},
            {"space": {"name": "Other project", "machine": None}, "tab": {"name": "Mod only"}, "choice": None},
            {"space": {"name": "Offline", "machine": "server"}, "tab": {"name": "Stopped"}, "choice": {"terminal": "server/t8", "title": "Offline terminal", "unavailable": True}},
        ]
        setup = {"layout-overview-unselected": 'this.overviewSelected = null;', "layout-overview-nested": 'this.fixture = splitCell(this.fixture, cells(this.fixture)[0].id, "down");', "actions-tabs": 'this.setActionMenu("tabs", cx);', "actions-cell": 'this.setActionMenu("cell", cx);', "actions-move": 'this.setActionMenu("cell", cx); this.chooseAction("Move", cx);', "actions-close": 'this.setActionMenu("tabs", cx); this.chooseAction("Close", cx);'}.get(role, "")
        fixture = fixture.replace("ACTION_SETUP", setup)
        folded = role.startswith("cell-folded")
        fold_setup = 'this.fixture = splitCell(this.fixture, cells(this.fixture)[0].id, "down");' if role == "cell-folded-column" else ''
        if folded:
            fold_setup += 'this.fixture = toggleFoldCell(this.fixture, cells(this.fixture)[0].id);'
        fixture = fixture.replace("FOLD_SETUP", fold_setup).replace("FOLDED", "true" if folded else "false")
        if folded:
            home = Path(temporary) / "isolated-home"
            home.mkdir(exist_ok=True)
            (home / "fold-label.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="100"><g transform="translate(3 0) rotate(90)"><path d="M0 0 L50 0 L50 -10 L0 -10 Z"/></g></svg>')
        fixture = fixture.replace("STATUS", json.dumps(role.removeprefix("status-") if role.startswith("status-") else None)).replace("OPTIONS", json.dumps(options)).replace("ENTRIES", json.dumps(entries)).replace("HOVERED", "true" if role == "cell-hover" else "false")
        (folder / "main.js").write_text(fixture)
        result = subprocess.run([binary, "check", str(folder)], env={**os.environ, "HERDR_APP_HOME": str(Path(temporary) / "isolated-home")})
        if result.returncode:
            raise SystemExit(f"Native view check failed: {role}")
        print(f"Native role checked: {role}", flush=True)
print("All native branches passed Herdr's check. Live resize/input behavior still requires the desktop app.")

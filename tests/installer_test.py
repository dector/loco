import json
import importlib.util
from unittest.mock import patch
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.home = Path(self.temporary.name) / "app-home"

    def tearDown(self):
        self.temporary.cleanup()

    def run_install(self, *args, env=None):
        return subprocess.run([sys.executable, str(ROOT / "native/install.py"), "--home", str(self.home), *args], capture_output=True, text=True, env=env)

    def test_plain_command_installs_then_updates_with_backup(self):
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        mod = self.home / "mods/focus-view"
        self.assertTrue((mod / "main.js").exists())
        self.assertTrue((mod / "fold-label.js").exists())
        self.assertTrue((mod / "fonts/outlines.js").exists())
        self.assertTrue((mod / "fonts/LICENSE").exists())
        layout = json.loads((self.home / "layouts/focus-view.json").read_text())
        self.assertEqual(layout["id"], "herdr-focus-root")
        for row in layout["children"][1]["children"]:
            for cell in row["children"]:
                body, header = cell["children"]
                self.assertEqual(body["id"], cell["id"] + "-body")
                self.assertEqual(header["content"]["props"]["role"], "cell")
        self.assertFalse((self.home / "settings.json").exists())
        (mod / "main.js").write_text("// previous code\n")
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        backups = list((self.home / "focus-view-backups").glob("*/focus-view/main.js"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), "// previous code\n")
        self.assertIn('from "gpui-kit"', (mod / "main.js").read_text())

    def test_shortcut_preserves_keys_and_backs_up_original(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = '{"global":{"ctrl-p":"app.palette"},"terminal":{"ctrl-c":"send:test"}}\n'
        keys.write_text(original)
        result = self.run_install("--skip-check", "--shortcut")
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = json.loads(keys.read_text())
        self.assertEqual(installed["global"]["ctrl-alt-shift-o"], "mod.open:focus-view")
        self.assertEqual(installed["layout:focus-view"]["ctrl-alt-shift-o"], "focus-view.leave")
        self.assertEqual(installed["layout:focus-view"]["alt-,"], "focus-view.tab-prev")
        self.assertEqual(installed["layout:focus-view"]["alt-."], "focus-view.tab-next")
        self.assertEqual(installed["global"]["ctrl-p"], "app.palette")
        self.assertEqual(installed["terminal"], {"ctrl-c": "send:test"})
        backups = list((self.home / "focus-view-backups").glob("*/keys.json"))
        self.assertEqual(backups[0].read_text(), original)

    def test_tab_shortcuts_migrate_only_owned_bracket_bindings(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        keys.write_text(json.dumps({"layout:focus-view": {
            "alt-[": "focus-view.tab-prev", "alt-]": "custom.action",
        }}))
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        context = json.loads(keys.read_text())["layout:focus-view"]
        self.assertNotIn("alt-[", context)
        self.assertEqual(context["alt-]"], "custom.action")
        self.assertEqual(context["alt-,"], "focus-view.tab-prev")
        self.assertEqual(context["alt-."], "focus-view.tab-next")
        self.assertEqual(context["ctrl-alt-."], "focus-view.toggle-overview")

    def test_tab_shortcut_conflict_leaves_keys_untouched(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = json.dumps({"global": {}, "layout:focus-view": {"alt-.": "custom.action"}})
        keys.write_text(original)
        result = self.run_install("--skip-check")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(keys.read_text(), original)

    def test_navigation_shortcuts_are_remapped_only_in_focus_view(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = {
            "global": {
                "alt-h": "pane.go:left", "alt-l": "pane.go:right",
                "alt-k": "pane.go:up", "alt-j": "pane.go:down",
                "ctrl-p": "app.palette", "alt-x": "pane.go:next",
            },
            "layout:focus-view": {
                "ctrl-h": "pane.go:left", "ctrl-l": "pane.go:right",
                "ctrl-k": "pane.go:up", "ctrl-j": "pane.go:down",
                "alt-h": "custom.action", "alt-l": "pane.go:up",
                "alt-k": None, "custom": {"action": "custom.action"},
                "existing": "focus-view.go:right",
            },
            "terminal": {"alt-j": "send:test"},
            "layout:main": {"alt-h": "pane.go:right"},
        }
        original_text = json.dumps(original) + "\n"
        keys.write_text(original_text)
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = json.loads(keys.read_text())
        expected = json.loads(original_text)
        expected["global"]["ctrl-alt-shift-o"] = "mod.open:focus-view"
        expected["layout:focus-view"].update({
            "alt-,": "focus-view.tab-prev", "alt-.": "focus-view.tab-next",
            "ctrl-alt-.": "focus-view.toggle-overview",
            "ctrl-alt-,": "focus-view.actions",
            "ctrl-alt-shift-o": "focus-view.leave",
            "ctrl-alt-f": "focus-view.toggle-zoom",
            "ctrl-h": "focus-view.go:left", "ctrl-l": "focus-view.go:right",
            "ctrl-k": "focus-view.go:up", "ctrl-j": "focus-view.go:down",
            "alt-l": "focus-view.go:up", "alt-j": "focus-view.go:down",
        })
        self.assertEqual(installed, expected)
        backups = list((self.home / "focus-view-backups").glob("*/keys.json"))
        self.assertEqual(backups[0].read_text(), original_text)
        # Rerunning neither replaces custom bindings nor changes migrated ones.
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(keys.read_text()), expected)

    def test_global_navigation_remaps_all_directions_without_adding_defaults(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        bindings = {f"custom-{direction}": f"pane.go:{direction}"
                    for direction in ("left", "right", "up", "down")}
        keys.write_text(json.dumps({"global": bindings}))
        result = self.run_install("--skip-check", "--shortcut")
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = json.loads(keys.read_text())
        self.assertEqual(installed["layout:focus-view"], {
            "alt-,": "focus-view.tab-prev", "alt-.": "focus-view.tab-next",
            "ctrl-alt-.": "focus-view.toggle-overview",
            "ctrl-alt-,": "focus-view.actions",
            "ctrl-alt-shift-o": "focus-view.leave",
            "ctrl-alt-f": "focus-view.toggle-zoom",
            **{f"custom-{direction}": f"focus-view.go:{direction}"
               for direction in ("left", "right", "up", "down")},
        })
        self.assertEqual(installed["global"], {
            **bindings, "ctrl-alt-shift-o": "mod.open:focus-view",
        })

    def test_zoom_shortcut_is_scoped_and_refuses_context_conflicts(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = {"global": {"ctrl-alt-f": "custom.global"}}
        keys.write_text(json.dumps(original))
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = json.loads(keys.read_text())
        self.assertEqual(installed["global"]["ctrl-alt-f"], "custom.global")
        self.assertEqual(installed["layout:focus-view"]["ctrl-alt-f"], "focus-view.toggle-zoom")
        installed["layout:focus-view"]["ctrl-alt-f"] = "custom.local"
        before = json.dumps(installed)
        keys.write_text(before)
        result = self.run_install("--skip-check")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(keys.read_text(), before)

    def test_no_shortcut_leaves_navigation_bindings_byte_for_byte(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = ('{"global":{"alt-h":"pane.go:left"}, '
                    '"layout:focus-view":{"alt-j":"pane.go:down"}}\n')
        keys.write_text(original)
        result = self.run_install("--skip-check", "--no-shortcut")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(keys.read_text(), original)
        self.assertFalse(list((self.home / "focus-view-backups").glob("*/keys.json")))

    def test_normal_install_registers_shortcut_unless_opted_out(self):
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = '{"global":{"ctrl-p":"app.palette"}}'
        keys.write_text(original)
        result = self.run_install("--skip-check", "--no-shortcut")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(keys.read_text(), original)
        result = self.run_install("--skip-check", "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(keys.read_text())["global"]["ctrl-alt-shift-o"], "mod.open:focus-view")

    def test_update_migrates_saved_focus_borders_without_losing_assignments_or_sizes(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        path = self.home / "layouts/focus-view.json"
        saved = json.loads(path.read_text())
        cell = saved["children"][1]["children"][0]["children"][0]
        cell.pop("focus")
        cell["border"]["width"] = 2
        legacy_cell = saved["children"][1]["children"][0]["children"][1]
        legacy_cell["border"]["width"] = 2
        legacy_cell["focus"] = {"border": {"width": 2, "color": "accent"}, "background": "custom"}
        cell["size"] = {"weight": 3}
        cell["children"][1]["content"]["props"]["selection"] = {"terminal": "t42"}
        original = json.dumps(saved)
        path.write_text(original)
        result = self.run_install("--skip-check", "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = json.loads(path.read_text())
        changed = updated["children"][1]["children"][0]["children"][0]
        self.assertEqual(changed["focus"]["border"], {"width": 2, "color": "#a68b55"})
        self.assertEqual(changed["border"], {"width": 2, "color": "border"})
        expected = json.loads(original)
        old = expected["children"][1]["children"][0]["children"][0]
        old["focus"] = changed["focus"]
        old["border"]["width"] = 2
        legacy = expected["children"][1]["children"][0]["children"][1]
        legacy["border"]["width"] = 2
        legacy["focus"]["border"] = {"width": 2, "color": "#a68b55"}
        self.assertEqual(updated, expected)
        backups = list((self.home / "focus-view-backups").glob("*/focus-view.json"))
        self.assertEqual(backups[0].read_text(), original)
        installed = path.read_text()
        result = self.run_install("--skip-check", "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(path.read_text(), installed)
        self.assertEqual(list((self.home / "focus-view-backups").glob("*/focus-view.json")), backups)

    def test_update_moves_legacy_headers_without_losing_saved_cell_data(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        path = self.home / "layouts/focus-view.json"
        saved = json.loads(path.read_text())
        row = saved["children"][1]["children"][0]
        row["size"] = {"weight": 7}
        cell = row["children"][0]
        cell["size"] = {"weight": 3}
        body, header = cell["children"]
        header["size"] = {"px": 42}
        header["content"]["props"].update({"name": "My terminal", "selection": {"terminal": "t42"}})
        body["content"] = {"terminal": "t42"}
        body["size"] = {"weight": 5}
        # Borders are already current: reordering must itself trigger a save.
        cell["children"] = [header, body]
        original = json.dumps(saved)
        path.write_text(original)
        expected = json.loads(original)
        expected["children"][1]["children"][0]["children"][0]["children"].reverse()
        result = self.run_install("--skip-check", "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(path.read_text()), expected)
        backups = list((self.home / "focus-view-backups").glob("*/focus-view.json"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), original)
        installed = path.read_text()
        result = self.run_install("--skip-check", "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(path.read_text(), installed)
        self.assertEqual(list((self.home / "focus-view-backups").glob("*/focus-view.json")), backups)

    def test_shortcut_refuses_conflicts_or_missing_defaults_before_install(self):
        result = self.run_install("--skip-check", "--shortcut")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.home / "mods/focus-view").exists())
        self.home.mkdir(parents=True)
        keys = self.home / "keys.json"
        original = '{"global":{"ctrl-alt-shift-o":"app.palette"}}'
        keys.write_text(original)
        result = self.run_install("--skip-check", "--shortcut")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("already has a binding", result.stderr)
        self.assertEqual(keys.read_text(), original)
        self.assertFalse((self.home / "mods/focus-view").exists())

    def test_update_backs_up_mod_and_keeps_layout_byte_for_byte(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        layout = self.home / "layouts/focus-view.json"
        saved = '{"id":"herdr-focus-root", "my-saved-layout": "do not touch"}\n'
        layout.write_text(saved)
        mod = self.home / "mods/focus-view/main.js"
        mod.write_text("// previous custom copy\n")
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(layout.read_text(), saved)
        backups = list((self.home / "focus-view-backups").glob("*/focus-view/main.js"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), "// previous custom copy\n")
        self.assertIn('from "gpui-kit"', mod.read_text())

    def test_existing_unrelated_layout_is_not_taken_over(self):
        layout = self.home / "layouts/focus-view.json"
        layout.parent.mkdir(parents=True)
        content = '{"id":"somebody-elses-layout"}\n'
        layout.write_text(content)
        result = self.run_install("--skip-check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unrelated", result.stderr)
        self.assertEqual(layout.read_text(), content)
        self.assertFalse((self.home / "mods/focus-view").exists())

    def load_installer(self):
        spec = importlib.util.spec_from_file_location("focus_installer", ROOT / "native/install.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_layout_staging_failure_leaves_previous_code_untouched(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        mod = self.home / "mods/focus-view/main.js"
        mod.write_text("// prior working code\n")
        layout_dir = self.home / "layouts"
        (layout_dir / "focus-view.json").unlink()
        layout_dir.rmdir()
        layout_dir.write_text("not a directory")
        with self.assertRaises(OSError):
            self.load_installer().install(["--home", str(self.home), "--skip-check", "--update"])
        self.assertEqual(mod.read_text(), "// prior working code\n")

    def test_layout_commit_failure_restores_previous_code(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        mod = self.home / "mods/focus-view/main.js"
        mod.write_text("// prior working code\n")
        layout = self.home / "layouts/focus-view.json"
        layout.unlink()
        original_replace = Path.replace
        def fail_layout_commit(path, target):
            if path.name.startswith(".focus-view-") and Path(target) == layout:
                raise OSError("simulated layout commit failure")
            return original_replace(path, target)
        with patch.object(Path, "replace", fail_layout_commit):
            with self.assertRaisesRegex(OSError, "simulated"):
                self.load_installer().install(["--home", str(self.home), "--skip-check", "--update"])
        self.assertEqual(mod.read_text(), "// prior working code\n")
        self.assertFalse(layout.exists())
        self.assertFalse(list(layout.parent.glob(".focus-view-*")))

    def test_first_install_layout_failure_removes_new_mod(self):
        layout = self.home / "layouts/focus-view.json"
        original_replace = Path.replace
        def fail_layout_commit(path, target):
            if path.name.startswith(".focus-view-") and Path(target) == layout:
                raise OSError("simulated layout commit failure")
            return original_replace(path, target)
        with patch.object(Path, "replace", fail_layout_commit):
            with self.assertRaisesRegex(OSError, "simulated"):
                self.load_installer().install(["--home", str(self.home), "--skip-check"])
        self.assertFalse((self.home / "mods/focus-view").exists())
        self.assertFalse(layout.exists())

    @unittest.skipIf(os.name == "nt", "fixture uses a Unix executable")
    def test_failed_native_check_installs_nothing(self):
        binaries = Path(self.temporary.name) / "bin"
        binaries.mkdir()
        binary = binaries / "herdr-app"
        binary.write_text("#!/bin/sh\nexit 1\n")
        binary.chmod(0o755)
        result = self.run_install(env={**os.environ, "PATH": str(binaries)})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("nothing was installed", result.stderr)
        self.assertFalse((self.home / "mods/focus-view").exists())
        self.assertFalse((self.home / "layouts/focus-view.json").exists())


if __name__ == "__main__":
    unittest.main()

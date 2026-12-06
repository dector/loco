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

    def test_installs_only_own_files_and_refuses_silent_overwrite(self):
        result = self.run_install("--skip-check")
        self.assertEqual(result.returncode, 0, result.stderr)
        mod = self.home / "mods/focus-view"
        self.assertTrue((mod / "main.js").exists())
        layout = json.loads((self.home / "layouts/focus-view.json").read_text())
        self.assertEqual(layout["id"], "herdr-focus-root")
        self.assertFalse((self.home / "settings.json").exists())
        result = self.run_install("--skip-check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--update", result.stderr)

    def test_update_backs_up_mod_and_keeps_layout_byte_for_byte(self):
        self.assertEqual(self.run_install("--skip-check").returncode, 0)
        layout = self.home / "layouts/focus-view.json"
        saved = '{"id":"herdr-focus-root", "my-saved-layout": "do not touch"}\n'
        layout.write_text(saved)
        mod = self.home / "mods/focus-view/main.js"
        mod.write_text("// previous custom copy\n")
        result = self.run_install("--skip-check", "--update")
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

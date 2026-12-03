#!/usr/bin/env python3
"""Import every Python module of ms_calendar with real Frappe installed.

CI job "Frappe v15 import" (.github/workflows/ci.yml) installs Frappe
version-15 (what UAT and live run) and runs this from the repo root:
    python .github/frappe_import_check.py

Why: on migrate, Frappe's remove_orphan_doctypes() deletes the DocType
record of any standard DocType whose controller fails to import (UAT,
30 Nov 2026: "Enablers Document Collection"). ci_check.py's app-imports
check catches the usual cause statically; this job also catches broken
imports of Frappe itself and of third-party packages.

Exit code 0 = every module imported, 1 = at least one failed.
"""
import importlib
import os
import sys
import traceback

APP = "ms_calendar"
SKIP_DIRS = {"node_modules", "__pycache__", "public", "templates", "www"}


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    os.makedirs(os.path.join(os.path.dirname(root), "logs"), exist_ok=True)  # frappe logger writes ../logs
    os.chdir(root)
    sys.path.insert(0, root)

    import frappe  # noqa: F401  (fails loudly if Frappe is not installed)
    print("Frappe", getattr(frappe, "__version__", "?"))

    mods = []
    for dirpath, dirnames, filenames in os.walk(os.path.join(root, APP)):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for f in filenames:
            if f.endswith(".py") and not f.startswith("test_"):
                mod = os.path.relpath(os.path.join(dirpath, f), root)[:-3].replace(os.sep, ".")
                if mod.endswith(".__init__"):
                    mod = mod[: -len(".__init__")]
                mods.append(mod)

    failed = []
    for mod in sorted(mods):
        try:
            m = importlib.import_module(mod)
            if not os.path.abspath(getattr(m, "__file__", "") or "").startswith(root):
                failed.append((mod, f"imported from outside the repo: {m.__file__}"))
        except Exception as e:  # noqa: BLE001
            failed.append((mod, f"{type(e).__name__}: {e}"))
            if os.environ.get("IMPORT_CHECK_TRACE"):
                traceback.print_exc()

    print(f"{len(mods)} modules checked")
    if failed:
        print(f"FAILED ({len(failed)}):")
        for mod, err in failed:
            print(f"  {mod} -> {err}")
            if os.environ.get("GITHUB_ACTIONS"):
                path = mod.replace(".", "/") + ".py"
                print(f"::error file={path},title=Frappe import::{err}")
        return 1
    print("OK: every module imports.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""CI checks for the ms_calendar Frappe app. No Frappe install needed.

Runs on GitHub Actions for every pull request (.github/workflows/ci.yml, one
job per check group), and locally:
  python3 .github/ci_check.py [--root PATH] [--only python,hooks,json,js,secrets]

Each check is a problem this repo has really had:
  1. python-syntax   every .py compiles.
  2. app-imports     every `from ms_calendar.x import y` names a module that is
                     in the tree and a `y` that module defines. (30 Nov 2026: a
                     committed file imported a name that existed only in
                     uncommitted code; UAT's migrate then deleted the
                     "Enablers Document Collection" DocType.)
  3. hooks-paths     every "ms_calendar.a.b.func" string in hooks.py resolves
                     to a module + function in the tree.
  4. hooks-assets    every "/assets/ms_calendar/..." file in hooks.py exists in
                     public/ (a missing file loads as 404 on every page).
  5. json            every .json parses.
  6. js-syntax       every .js parses (node --check), if node is installed.
  7. no-submittable  no DocType JSON has "is_submittable": 1 (team rule: use a
                     status field instead).
  8. secrets         no API tokens / private keys in the tree (the repo is public).

Exit code 0 = all passed, 1 = at least one failed.
"""
import argparse
import ast
import json
import os
import re
import shutil
import subprocess
import sys

APP = "ms_calendar"
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".github", "dist", "build"}

SECRET_PATTERNS = [
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"), "GitHub token"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{40,}\b"), "GitHub token"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AWS access key"),
    (re.compile(r"\bsk-(?:ant-|or-)?[A-Za-z0-9_-]{30,}\b"), "AI API key"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), "Google API key"),
    (re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"), "private key"),
    (re.compile(r"""["'](?:api_secret|client_secret|password)["']\s*:\s*["'][^"'\s]{12,}["']"""), "hard-coded secret"),
    (re.compile(r"Authorization['\"]?\s*[:=]\s*['\"]token\s+[a-f0-9]{15}:[a-f0-9]{15}"), "Frappe API key:secret"),
]


def walk(root, exts):
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
        for f in files:
            if f.endswith(exts):
                yield os.path.join(d, f)


class Result:
    def __init__(self):
        self.errors = []
        self.counts = {}

    def fail(self, check, path, msg):
        self.errors.append((check, path, msg))

    def ran(self, check, n):
        self.counts[check] = n


def rel(root, p):
    return os.path.relpath(p, root)


# ---- module index -----------------------------------------------------------

def module_file(root, dotted):
    """ms_calendar.api.ms_field -> path of ms_field.py or package __init__.py."""
    base = os.path.join(root, *dotted.split("."))
    if os.path.isfile(base + ".py"):
        return base + ".py"
    if os.path.isfile(os.path.join(base, "__init__.py")):
        return os.path.join(base, "__init__.py")
    if os.path.isdir(base):  # namespace-style package without __init__
        return base
    return None


_defs_cache = {}


def top_level_names(path):
    """Names a module defines at top level (None = can't tell, e.g. `import *`)."""
    if path in _defs_cache:
        return _defs_cache[path]
    names = set()
    try:
        tree = ast.parse(open(path, encoding="utf-8").read(), path)
    except (SyntaxError, UnicodeDecodeError):
        _defs_cache[path] = None
        return None

    def collect(body):
        for node in body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.add(node.name)
            elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for t in targets:
                    for n in ast.walk(t):
                        if isinstance(n, ast.Name):
                            names.add(n.id)
            elif isinstance(node, ast.Import):
                for a in node.names:
                    names.add((a.asname or a.name).split(".")[0])
            elif isinstance(node, ast.ImportFrom):
                for a in node.names:
                    if a.name == "*":
                        return False
                    names.add(a.asname or a.name)
            elif isinstance(node, (ast.If, ast.Try, ast.With)):
                for sub in ("body", "orelse", "finalbody"):
                    if collect(getattr(node, sub, []) or []) is False:
                        return False
                for h in getattr(node, "handlers", []) or []:
                    if collect(h.body) is False:
                        return False
        return True

    ok = collect(tree.body)
    _defs_cache[path] = names if ok and "__getattr__" not in names else None
    return _defs_cache[path]


def name_exists(root, module_dotted, name):
    path = module_file(root, module_dotted)
    if path is None:
        return False, f"module {module_dotted} not found"
    if module_file(root, module_dotted + "." + name):  # submodule
        return True, ""
    if os.path.isdir(path):
        return False, f"{name} not found in package {module_dotted}"
    names = top_level_names(path)
    if names is None or name in names:
        return True, ""
    return False, f"{name} is not defined in {module_dotted}"


def package_of(root, path):
    parts = os.path.relpath(path, root)[:-3].split(os.sep)
    if parts[-1] == "__init__":
        return ".".join(parts[:-1])
    return ".".join(parts[:-1])


# ---- checks -----------------------------------------------------------------

def check_python(root, res):
    files = list(walk(root, (".py",)))
    res.ran("python-syntax", len(files))
    imports = 0
    for p in files:
        try:
            tree = ast.parse(open(p, encoding="utf-8").read(), p)
        except SyntaxError as e:
            res.fail("python-syntax", rel(root, p), f"line {e.lineno}: {e.msg}")
            continue
        pkg = package_of(root, p)
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                if node.level:
                    base = pkg.split(".")
                    if node.level > 1:
                        base = base[: -(node.level - 1)]
                    mod = ".".join(base + ([node.module] if node.module else []))
                else:
                    mod = node.module or ""
                if not (mod == APP or mod.startswith(APP + ".")):
                    continue
                imports += 1
                if module_file(root, mod) is None:
                    res.fail("app-imports", rel(root, p), f"line {node.lineno}: module {mod} not found")
                    continue
                for a in node.names:
                    if a.name == "*":
                        continue
                    ok, why = name_exists(root, mod, a.name)
                    if not ok:
                        res.fail("app-imports", rel(root, p), f"line {node.lineno}: {why}")
            elif isinstance(node, ast.Import):
                for a in node.names:
                    if a.name == APP or a.name.startswith(APP + "."):
                        imports += 1
                        if module_file(root, a.name) is None:
                            res.fail("app-imports", rel(root, p), f"line {node.lineno}: module {a.name} not found")
    res.ran("app-imports", imports)


def check_hooks(root, res):
    hooks = os.path.join(root, APP, "hooks.py")
    if not os.path.isfile(hooks):
        return
    tree = ast.parse(open(hooks, encoding="utf-8").read(), hooks)
    paths = assets = 0
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
            continue
        s = node.value.strip()
        if re.fullmatch(rf"{APP}(\.\w+){{2,}}", s):
            paths += 1
            mod, _, fn = s.rpartition(".")
            if module_file(root, s):  # a module path (e.g. doctype_js target) is fine
                continue
            ok, why = name_exists(root, mod, fn)
            if not ok:
                res.fail("hooks-paths", f"{APP}/hooks.py", f"line {node.lineno}: {s}: {why}")
        elif s.startswith(f"/assets/{APP}/"):
            assets += 1
            f = s.split("?")[0][len(f"/assets/{APP}/"):]
            if not os.path.isfile(os.path.join(root, APP, "public", f)):
                res.fail("hooks-assets", f"{APP}/hooks.py", f"line {node.lineno}: {s}: file public/{f} is not in the tree")
    res.ran("hooks-paths", paths)
    res.ran("hooks-assets", assets)


def check_json(root, res):
    files = list(walk(root, (".json",)))
    res.ran("json", len(files))
    sub = 0
    for p in files:
        try:
            data = json.load(open(p, encoding="utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            res.fail("json", rel(root, p), str(e)[:160])
            continue
        if isinstance(data, dict) and data.get("doctype") == "DocType":
            sub += 1
            if data.get("is_submittable"):
                res.fail("no-submittable", rel(root, p), "is_submittable is 1 (use a status field)")
    res.ran("no-submittable", sub)


def check_js(root, res):
    node = shutil.which("node")
    if not node:
        print("  (node not installed: js-syntax skipped)")
        return
    files = list(walk(root, (".js",)))
    files = [f for f in files if not f.endswith(".min.js")]
    res.ran("js-syntax", len(files))
    for p in files:
        r = subprocess.run([node, "--check", p], capture_output=True, text=True)
        if r.returncode:
            msg = (r.stderr.strip().splitlines() or ["syntax error"])
            line = next((m for m in msg if "SyntaxError" in m), msg[-1])
            where = msg[0].split(":")[-1] if msg else ""
            res.fail("js-syntax", rel(root, p), f"line {where}: {line.strip()}")


def check_secrets(root, res):
    n = 0
    for p in walk(root, (".py", ".js", ".json", ".html", ".md", ".txt", ".toml", ".cfg", ".yml", ".yaml", ".css")):
        n += 1
        try:
            text = open(p, encoding="utf-8", errors="ignore").read()
        except OSError:
            continue
        for rx, label in SECRET_PATTERNS:
            m = rx.search(text)
            if m:
                line = text.count("\n", 0, m.start()) + 1
                res.fail("secrets", rel(root, p), f"line {line}: looks like a {label}")
    res.ran("secrets", n)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    ap.add_argument("--only", default="python,hooks,json,js,secrets",
                    help="comma list of check groups: python, hooks, json, js, secrets (default: all)")
    args = ap.parse_args()
    root = os.path.abspath(args.root)
    groups = {g.strip() for g in args.only.split(",") if g.strip()}
    unknown = groups - {"python", "hooks", "json", "js", "secrets"}
    if unknown:
        ap.error(f"unknown check group(s): {', '.join(sorted(unknown))}")
    res = Result()
    if "python" in groups:
        check_python(root, res)
    if "hooks" in groups:
        check_hooks(root, res)
    if "json" in groups:
        check_json(root, res)
    if "js" in groups:
        check_js(root, res)
        if not shutil.which("node"):
            res.fail("js-syntax", "-", "node is not installed")
    if "secrets" in groups:
        check_secrets(root, res)

    order = ["python-syntax", "app-imports", "hooks-paths", "hooks-assets", "json", "js-syntax", "no-submittable", "secrets"]
    failed = {c for c, _, _ in res.errors}
    print("ms_calendar CI")
    for c in order:
        if c not in res.counts:
            continue
        mark = "FAIL" if c in failed else "ok  "
        print(f"  {mark} {c:<15} {res.counts[c]} checked")
    if res.errors:
        print("\nProblems:")
        for c, p, m in res.errors:
            print(f"  [{c}] {p}: {m}")
            if os.environ.get("GITHUB_ACTIONS"):
                print(f"::error file={p},title={c}::{m}")
        print(f"\n{len(res.errors)} problem(s).")
        return 1
    print("\nAll checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

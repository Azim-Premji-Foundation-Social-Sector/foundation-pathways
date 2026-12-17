#!/usr/bin/env python3
"""CI checks for the ms_calendar Frappe app. No Frappe install needed.

Runs on GitHub Actions for every pull request (.github/workflows/ci.yml, one
job per check group), and locally:
  python3 .github/ci_check.py [--root PATH] [--only python,hooks,json,js,secrets,guards]
                               [--base GIT_REF]     (guards: what changed since GIT_REF)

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
  9. patches         every line of patches.txt is a module with an execute().
 10. sync-guard      api/sync_client_scripts.py still has DEV_ONLY_FORM_DOCTYPES
                     (it stops older local JS overwriting prod's live scripts
                     after every migrate).
 Release guards (--only guards --base REF; only look at files the PR changes):
 11. live-custom     the PR must not add/change the JSON of a DocType that is a
                     Custom DocType (custom=1) on live: a migrate would turn it
                     into a standard DocType with this file's (older) fields.
                     List: .github/live_custom_doctypes.sha256 (hashed names).
 12. fixtures        fixtures/*.json is imported with force=True on EVERY
                     migrate and overwrites the live records. A PR that changes
                     it fails until someone compared it with live and added the
                     PR label "fixtures-checked".
 13. guest-api       new @frappe.whitelist(allow_guest=True) functions are listed
                     as warnings (anyone on the internet can call them).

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
        self.warnings = []
        self.counts = {}

    def warn(self, check, path, msg):
        self.warnings.append((check, path, msg))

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


def check_patches(root, res):
    path = os.path.join(root, APP, "patches.txt")
    if not os.path.isfile(path):
        return
    n = 0
    for i, line in enumerate(open(path, encoding="utf-8"), 1):
        line = line.split("#", 1)[0].strip()
        if not line or line.startswith("["):
            continue
        n += 1
        mod = line.split()[0]
        if mod.startswith("execute:"):
            continue
        f = module_file(root, mod)
        if not f or os.path.isdir(f):
            res.fail("patches", f"{APP}/patches.txt", f"line {i}: {mod}: module not found")
            continue
        names = top_level_names(f)
        if names is not None and "execute" not in names:
            res.fail("patches", f"{APP}/patches.txt", f"line {i}: {mod} has no execute()")
    res.ran("patches", n)


def check_sync_guard(root, res):
    path = os.path.join(root, APP, "api", "sync_client_scripts.py")
    if not os.path.isfile(path):
        return
    res.ran("sync-guard", 1)
    names = top_level_names(path) or set()
    if "DEV_ONLY_FORM_DOCTYPES" not in names:
        res.fail("sync-guard", rel(root, path),
                 "DEV_ONLY_FORM_DOCTYPES is gone: after every migrate, older local JS would overwrite prod's live Client Scripts")


def _git(root, *args):
    r = subprocess.run(["git", "-C", root, *args], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def _name_hash(name):
    import hashlib
    return hashlib.sha256(name.strip().lower().encode()).hexdigest()


def check_guards(root, res, base):
    if not base or set(base) == {"0"}:
        print("  (no --base: release guards skipped)")
        return
    out = _git(root, "diff", "--name-only", "--diff-filter=ACMR", f"{base}...HEAD")
    if out is None:
        out = _git(root, "diff", "--name-only", "--diff-filter=ACMR", base, "HEAD")
    if out is None:
        res.fail("guards", "-", f"could not diff against {base} (checkout needs fetch-depth: 0)")
        return
    changed = [f for f in out.splitlines() if f.strip()]
    res.ran("changed-files", len(changed))

    # 11. live-custom DocTypes
    hashes = set()
    lst = os.path.join(root, ".github", "live_custom_doctypes.sha256")
    if os.path.isfile(lst):
        hashes = {h.strip() for h in open(lst) if re.fullmatch(r"[0-9a-f]{64}", h.strip())}
    seen = 0
    for f in changed:
        if not (f.endswith(".json") and "/doctype/" in f):
            continue
        try:
            data = json.load(open(os.path.join(root, f), encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not (isinstance(data, dict) and data.get("doctype") == "DocType"):
            continue
        seen += 1
        if _name_hash(data.get("name", "")) in hashes:
            res.fail("live-custom", f, f'"{data.get("name")}" is a Custom DocType (custom=1) on live. Shipping its JSON '
                     "would turn it into a standard DocType on migrate. Change it on the site (Customize / DocType form), "
                     "and drop this file from the PR.")
    res.ran("live-custom", seen)

    # 12. fixtures
    fx = [f for f in changed if f.startswith(f"{APP}/fixtures/") and f.endswith(".json")]
    res.ran("fixtures", len(fx))
    if fx and os.environ.get("FIXTURES_CHECKED", "").lower() != "true":
        for f in fx:
            res.fail("fixtures", f, "fixtures are force-imported on EVERY migrate and overwrite the live records. Compare "
                     "each record with live first, then add the PR label \"fixtures-checked\" and re-run.")

    # 13. new guest endpoints (warning only)
    def guest_funcs(src):
        try:
            tree = ast.parse(src)
        except SyntaxError:
            return set()
        found = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for d in node.decorator_list:
                    if isinstance(d, ast.Call) and any(
                            k.arg == "allow_guest" and isinstance(k.value, ast.Constant) and k.value.value
                            for k in d.keywords):
                        found.add(node.name)
        return found

    g = 0
    for f in changed:
        if not f.endswith(".py"):
            continue
        try:
            now = guest_funcs(open(os.path.join(root, f), encoding="utf-8").read())
        except OSError:
            continue
        before = guest_funcs(_git(root, "show", f"{base}:{f}") or "")
        for fn in sorted(now - before):
            g += 1
            res.warn("guest-api", f, f"new guest endpoint {fn}(): anyone can call it — check permissions + rate_limit")
    res.ran("guest-api", g)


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
                    help="comma list of check groups: python, hooks, json, js, secrets, guards "
                         "(default: all but guards)")
    ap.add_argument("--base", default="", help="git ref the PR is compared with (guards)")
    args = ap.parse_args()
    root = os.path.abspath(args.root)
    groups = {g.strip() for g in args.only.split(",") if g.strip()}
    unknown = groups - {"python", "hooks", "json", "js", "secrets", "guards"}
    if unknown:
        ap.error(f"unknown check group(s): {', '.join(sorted(unknown))}")
    res = Result()
    if "python" in groups:
        check_python(root, res)
    if "hooks" in groups:
        check_hooks(root, res)
        check_patches(root, res)
        check_sync_guard(root, res)
    if "json" in groups:
        check_json(root, res)
    if "js" in groups:
        check_js(root, res)
        if not shutil.which("node"):
            res.fail("js-syntax", "-", "node is not installed")
    if "secrets" in groups:
        check_secrets(root, res)
    if "guards" in groups:
        check_guards(root, res, args.base)

    order = ["python-syntax", "app-imports", "hooks-paths", "hooks-assets", "patches", "sync-guard", "json", "js-syntax",
             "no-submittable", "secrets", "changed-files", "live-custom", "fixtures", "guest-api"]
    failed = {c for c, _, _ in res.errors}
    print("ms_calendar CI")
    for c in order:
        if c not in res.counts:
            continue
        warned = {w[0] for w in res.warnings}
        mark = "FAIL" if c in failed else ("warn" if c in warned else "ok  ")
        print(f"  {mark} {c:<15} {res.counts[c]} checked")
    if res.warnings:
        print("\nWarnings:")
        for c, p, m in res.warnings:
            print(f"  [{c}] {p}: {m}")
            if os.environ.get("GITHUB_ACTIONS"):
                print(f"::warning file={p},title={c}::{m}")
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

#!/usr/bin/env python3
"""
scripts/function-size-lint.py and its measurer: each rule fires on a fixture
tree, at its boundary, and stays quiet one step inside it; each naming and
counting rule of scripts/function-size-measure.mjs gives the key and the size
it documents. The lint is what keeps a split function from growing back, so a
rule that quietly stopped firing, or a key that drifted, would let it.

Mutation checks: change `>` to `>=` in `size_finding` for the cap and the
"exactly at the cap" case fails; drop the `size > recorded` arm and the "over
its recorded size" case fails; drop the `size <= LINE_CAP` arm and the stale
cases fail; delete the `raised_entries` call in `lint` and the baseline cases
fail; drop the `measured_enough` check and the empty-scan cases fail; widen
`_NOT_PRODUCTION` or narrow `_SOURCE_FILE` and the file-kind cases fail; drop
the trailing comment ranges in the measurer and the JSX comment case fails.

Needs Node and `pnpm install` in app/, as the lint does.

Run: python3 scripts/test/function_size_lint_test.py
"""

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "function-size-lint.py"

spec = importlib.util.spec_from_file_location("function_size_lint", SCRIPT)
fsl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fsl)

PASSED = 0
FAILED = 0

CAP = fsl.LINE_CAP
FILE = "app/src/a.ts"
KEY = f"{FILE}::big"


def check(name: str, condition: bool, detail: str = "") -> None:
    global PASSED, FAILED
    if condition:
        PASSED += 1
        print(f"  ok    {name}")
    else:
        FAILED += 1
        print(f"  FAIL  {name}{': ' + detail if detail else ''}")


def function_of(lines: int, name: str = "big") -> str:
    """A function declaration the measurer counts at exactly `lines` lines."""
    body = "".join(f"  const v{i} = {i};\n" for i in range(lines - 2))
    return f"function {name}() {{\n{body}}}\n"


def tree(files: dict[str, str], exceptions: dict | None = None) -> Path:
    root = Path(tempfile.mkdtemp(prefix="function-size-lint-test-"))
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    (root / "scripts").mkdir(exist_ok=True)
    exceptions = exceptions if exceptions is not None else {"functions": {}}
    (root / fsl.EXCEPTIONS_PATH).write_text(json.dumps(exceptions), encoding="utf-8")
    return root


def run(root: Path, *extra: str) -> tuple[int, str]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        code = fsl.main(["--root", str(root), *extra])
    return code, out.getvalue()


def fails(files: dict[str, str], exceptions: dict | None = None, *extra: str) -> str | None:
    """The report if the lint rejects this tree, None if it passes."""
    code, out = run(tree(files, exceptions), *extra)
    return out if code == 1 else None


def passes(files: dict[str, str], exceptions: dict | None = None, *extra: str) -> bool:
    code, out = run(tree(files, exceptions), *extra)
    return code == 0 and out == ""


def listed(functions: dict[str, int]) -> dict:
    return {"functions": functions}


def baseline_args(functions: dict[str, int]) -> tuple[str, str]:
    path = Path(tempfile.mkdtemp(prefix="function-size-lint-base-")) / "base.json"
    path.write_text(json.dumps(listed(functions)), encoding="utf-8")
    return ("--baseline", str(path))


def measure(source: str, name: str = "app/src/m.tsx") -> dict[str, int]:
    """The sizes the measurer reports for one file, keyed by the name after `::`."""
    sizes = fsl.measure_functions(tree({name: source}))
    return {key.split("::", 1)[1]: size for key, size in sizes.items()}


# The real tree holds thousands of functions; a fixture tree holds a handful.
fsl.MIN_FUNCTIONS = 1

print("the cap")
check("a function exactly at the cap passes", passes({FILE: function_of(CAP)}))
check("a function one line over the cap with no entry fails", fails({FILE: function_of(CAP + 1)}) is not None)
report = fails({FILE: function_of(CAP + 1)}) or ""
check(
    "the failure names the function, its size and the cap",
    KEY in report and f"{CAP + 1} lines" in report and f"cap of {CAP}" in report,
    report,
)
check("an electron function is held to the same cap", fails({"app/electron/a.ts": function_of(CAP + 1)}) is not None)

print("which files are production code")
for name in ("app/src/a.ts", "app/src/a.tsx", "app/electron/a.ts", "app/src/deep/er/a.tsx"):
    check(f"{name} is held to the cap", fails({name: function_of(CAP + 1)}) is not None)
for name in (
    "app/src/a.test.ts",
    "app/src/a.test.tsx",
    "app/src/a.testkit.ts",
    "app/src/a.testkit.tsx",
    "app/src/test/helpers.tsx",
    "app/src/types/a.d.ts",
    "app/scripts/a.ts",
    "app/a.ts",
    "app/src/a.js",
    "engine/src/a.ts",
):
    check(f"{name} is not", passes({FILE: function_of(2), name: function_of(CAP * 2)}))

print("how lines are counted")
sizes = measure(
    "function f() {\n"
    "\n"
    "  // a comment line\n"
    "  /* a block\n"
    "     comment */\n"
    "  const a = 1; // a trailing comment\n"
    "  /* leading */ const b = 2;\n"
    "  const s = '// not a comment';\n"
    "  return a + b + s.length;\n"
    "}\n"
)
check("blank and comment-only lines are skipped, code lines with a comment are not", sizes == {"f": 6}, str(sizes))
sizes = measure(
    "function C() {\n"
    "  return (\n"
    "    <div>\n"
    "      {/* a JSX comment */}\n"
    "      {/*\n"
    "        a JSX block comment\n"
    "      */}\n"
    "      <span\n"
    "        // a comment among the attributes\n"
    "        id='x'\n"
    "      />\n"
    "      // text, not a comment\n"
    "    </div>\n"
    "  );\n"
    "}\n"
)
# Lines 1-3, both lines holding `{/* */}` braces, 5's opening `{/*`, 7's `*/}`,
# 8, 10-15: everything but the two comment-only lines.
check("JSX comments are comments, JSX text is code, braces are code", sizes == {"C": 13}, str(sizes))
sizes = measure("function g() {\n  return `x\n\n// in a template\n`;\n}\n")
check("a blank line inside a template literal is skipped, a `//` in one is code", sizes == {"g": 5}, str(sizes))
sizes = measure("function outer() {\n  function inner() {\n    return 1;\n  }\n  return inner();\n}\n")
check("a nested function counts toward its parent and itself", sizes == {"outer": 6, "outer.inner": 3}, str(sizes))
sizes = measure("function one() { return 1; }\n")
check("a one-line function is one line", sizes == {"one": 1}, str(sizes))
sizes = measure("function over(a: string): void;\nfunction over(a: unknown) {\n  return a;\n}\n")
check("an overload signature is not a function and takes no ordinal", sizes == {"over": 3}, str(sizes))

print("how functions are named")
sizes = measure(
    "export function Declared() { return 1; }\n"
    "export const Arrow = () => 1;\n"
    "const Expr = function named() { return 1; };\n"
    "export const Memo = memo(forwardRef((props, ref) => null));\n"
    "export const useStore = create<State>()((set) => ({ open: () => set({}) }));\n"
    "export default function () { return 1; }\n"
)
check(
    "declarations, bindings and wrapping calls take the binding's name",
    sizes
    == {
        "Declared": 1,
        "Arrow": 1,
        "Expr": 1,
        "Memo": 1,
        "useStore": 1,
        "useStore.open": 1,
        "default": 1,
    },
    str(sizes),
)
sizes = measure(
    "class Store {\n"
    "  constructor() {}\n"
    "  get size() { return 1; }\n"
    "  load() { return 1; }\n"
    "  field = () => 1;\n"
    "}\n"
    "const api = { fetch() { return 1; }, 'quoted-key': () => 1 };\n"
    "window.onload = () => 1;\n"
    "export default () => 1;\n"
)
check(
    "methods, accessors, fields, properties and assignments take their own name",
    sizes
    == {
        "Store.constructor": 1,
        "Store.size": 1,
        "Store.load": 1,
        "Store.field": 1,
        "fetch": 1,
        "quoted-key": 1,
        "onload": 1,
        "default": 1,
    },
    str(sizes),
)
sizes = measure(
    "function View() {\n"
    "  useEffect(() => {}, []);\n"
    "  useEffect(() => {}, []);\n"
    "  const rows = items.map((item) => item);\n"
    "  items.forEach(function () {});\n"
    "  (() => 1)();\n"
    "  return <button onClick={() => 1} />;\n"
    "}\n"
)
check(
    "callbacks take the called function's name, and a repeat in one scope its ordinal",
    sizes
    == {
        "View": 8,
        "View.useEffect()": 1,
        "View.useEffect()#2": 1,
        "View.rows": 1,
        "View.forEach()": 1,
        "View.<anonymous>": 1,
        "View.onClick": 1,
    },
    str(sizes),
)
before = measure("function A() {\n  return 1;\n}\n")
after = measure("\n\n// moved down\n\nfunction A() {\n  return 1;\n}\n")
check("a key survives a line move", before == after == {"A": 3}, f"{before} {after}")

print("an exception")
big = CAP + 100
check("a function at its recorded size passes", passes({FILE: function_of(big)}, listed({KEY: big})))
check(
    "a function under its recorded size, still over the cap, passes",
    passes({FILE: function_of(big - 1)}, listed({KEY: big})),
)
report = fails({FILE: function_of(big + 1)}, listed({KEY: big})) or ""
check("a function one line over its recorded size fails", report != "", report)
check(
    "the failure names the function, its size and the recorded size",
    KEY in report and f"{big + 1} lines" in report and f"recorded {big}" in report,
    report,
)

print("a stale entry")
report = fails({FILE: function_of(CAP)}, listed({KEY: big})) or ""
check("a function now at the cap with an entry fails", "stale" in report and KEY in report, report)
report = fails({FILE: function_of(10)}, listed({KEY: big})) or ""
check("a function now far under the cap with an entry fails", "stale" in report, report)
report = fails({FILE: function_of(big, "renamed")}, listed({KEY: big})) or ""
check(
    "a renamed function is a stale entry and an unlisted one",
    "no such function" in report and f"{FILE}::renamed" in report,
    report,
)

print("an entry of a malformed shape is exit 2")
for label, text in (
    ("not JSON", "{"),
    ("a list", "[]"),
    ("another key", '{"functions": {}, "cap": 1}'),
    ("the test-size key", '{"files": {}}'),
    ("functions not an object", '{"functions": []}'),
    ("a size at the cap", json.dumps(listed({KEY: CAP}))),
    ("a size under the cap", json.dumps(listed({KEY: 3}))),
    ("a boolean size", json.dumps(listed({KEY: True}))),
    ("a string size", json.dumps(listed({KEY: "900"}))),
):
    root = tree({FILE: function_of(2)})
    (root / fsl.EXCEPTIONS_PATH).write_text(text, encoding="utf-8")
    code, _ = run(root)
    check(f"{label} is exit 2, not a pass", code == 2)
missing = tree({FILE: function_of(2)})
(missing / fsl.EXCEPTIONS_PATH).unlink()
check("a missing exceptions file is exit 2", run(missing)[0] == 2)

print("a scan that measured nothing")
fsl.MIN_FUNCTIONS = 5000
code, out = run(tree({FILE: function_of(2)}))
check("a tree with a handful of functions is exit 2", code == 2 and "fewer than 5000" in out, out)
code, out = run(tree({FILE: function_of(2)}), "--measure")
check("--measure refuses the same scan", code == 2 and "fewer than 5000" in out, out)
fsl.MIN_FUNCTIONS = 1
code, out = run(tree({"docs/a.md": "x\n", "app/src/a.test.ts": function_of(2)}))
check("even a floor of one fails on a tree with no production function", code == 2, out)
not_a_repo = Path(tempfile.mkdtemp(prefix="function-size-lint-norepo-"))
(not_a_repo / "scripts").mkdir()
(not_a_repo / fsl.EXCEPTIONS_PATH).write_text(json.dumps(listed({})), encoding="utf-8")
# Stops git looking for a repository above the temp directory, so the case holds
# wherever TMPDIR lives.
os.environ["GIT_CEILING_DIRECTORIES"] = str(not_a_repo.parent)
code, out = run(not_a_repo)
del os.environ["GIT_CEILING_DIRECTORIES"]
check("a root that is not a repository is exit 2", code == 2, out)
real_measurer = fsl.MEASURER
fsl.MEASURER = real_measurer.with_name("no-such-measurer.mjs")
code, out = run(tree({FILE: function_of(2)}))
fsl.MEASURER = real_measurer
check("a measurer that fails is exit 2 and names the install", code == 2 and "pnpm install" in out, out)

print("--baseline")
args = baseline_args({KEY: big})
check("an entry equal to the baseline's passes", passes({FILE: function_of(big)}, listed({KEY: big}), *args))
args = baseline_args({KEY: big + 100})
check("an entry lower than the baseline's passes", passes({FILE: function_of(big)}, listed({KEY: big}), *args))
args = baseline_args({KEY: big, f"{FILE}::gone": big})
check("an entry removed since the baseline passes", passes({FILE: function_of(big)}, listed({KEY: big}), *args))
args = baseline_args({KEY: big - 10})
report = fails({FILE: function_of(big)}, listed({KEY: big}), *args) or ""
check(
    "an entry raised above the baseline's fails, naming both sizes",
    "raised" in report and KEY in report and f"from {big - 10} to {big}" in report,
    report,
)
args = baseline_args({})
report = fails({FILE: function_of(big)}, listed({KEY: big}), *args) or ""
check("an entry the baseline does not have fails", "new exception" in report and KEY in report, report)
bad_baseline = Path(tempfile.mkdtemp(prefix="function-size-lint-base-")) / "bad.json"
bad_baseline.write_text("[]", encoding="utf-8")
code, _ = run(tree({FILE: function_of(2)}), "--baseline", str(bad_baseline))
check("a malformed baseline is exit 2", code == 2)
code, _ = run(tree({FILE: function_of(2)}), "--baseline", str(bad_baseline.parent / "absent.json"))
check("a missing baseline file is exit 2", code == 2)

print("--measure")
root = tree(
    {
        FILE: function_of(big) + function_of(CAP, "atCap"),
        "app/electron/b.ts": function_of(CAP + 1, "over"),
        "app/src/c.test.ts": function_of(CAP * 2, "inTest"),
    }
)
code, out = run(root, "--measure")
measured = json.loads(out)
expected = listed({KEY: big, "app/electron/b.ts::over": CAP + 1})
check("--measure lists exactly the production functions over the cap", measured == expected, out)
check("--measure sorts its entries", list(measured["functions"]) == sorted(measured["functions"]))
(root / fsl.EXCEPTIONS_PATH).write_text(out, encoding="utf-8")
code, out = run(root)
check("the tree passes against its own --measure", code == 0 and out == "", out)
code, out = run(root, "--measure")
check("--measure is stable once seeded", json.loads(out) == measured)

print("a staged file counts too")
root = tree({FILE: function_of(CAP + 1)})
subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
check("a staged function over the cap fails", run(root)[0] == 1)

print(f"\n{PASSED} passed, {FAILED} failed")
sys.exit(1 if FAILED else 0)

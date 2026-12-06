#!/usr/bin/env python3
"""
Holds app production functions to a line cap, with exceptions that only shrink.

A function split for size with no budget behind it grows back, and the
longest functions are where fixes land and branches conflict. The cap is a
number the owner sets here, `LINE_CAP`, not one that follows the code.

A production function is any function, method or arrow in a `.ts` or `.tsx`
file under `app/src` or `app/electron`, except `*.d.ts`, `*.test.ts(x)`,
`*.testkit.ts(x)` and the test support under `app/src/test/`. Its size is
ESLint's `max-lines-per-function` with blank and comment-only lines skipped,
and a nested function counts toward its parent too.
scripts/function-size-measure.mjs does the measuring and documents how a
function is named: `<file>::<scope>.<name>`, a key that survives line moves.

A function over the cap has an entry in scripts/function-size-exceptions.json
holding the size it had when the entry was written, and is held to that
instead. The function may only shrink:

  - a function over the cap with no entry fails: split it, do not list it;
  - a function over its recorded size fails;
  - an entry whose function is now within the cap (or gone, which includes
    renamed or moved to another file) fails as stale;
  - with --baseline, an entry that is new or higher than the baseline's
    fails, so a pull request cannot raise an exception to make room.

A run that measures almost no functions fails too: a wrong root, a changed
file pattern or a broken measurer would otherwise pass forever.

Usage: function-size-lint.py [--root DIR] [--baseline FILE] [--measure]

  --root DIR       the repository root (default: the parent of scripts/)
  --baseline FILE  an exceptions file from the base branch; any entry that is
                   new or higher than the baseline's fails
  --measure        print the exceptions file the current tree would need and
                   exit, for seeding it or lowering it by hand

Needs Node and the app's install (`pnpm install` in app/), for TypeScript's
parser. Exits 0 when clean, 1 on findings, 2 on a malformed exceptions file, a
measurer that failed, or a scan that measured too few functions. Prints
nothing on success.
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

# Fixed by the owner. A function past it is split, and the cap is not raised
# to fit one.
LINE_CAP = 200

# Fewer functions than this means the scan or the measurer is broken, not that
# the app shrank: the tree held twelve thousand when the cap was set.
MIN_FUNCTIONS = 5000

EXCEPTIONS_PATH = Path("scripts") / "function-size-exceptions.json"
MEASURER = Path(__file__).resolve().with_name("function-size-measure.mjs")

_SOURCE_FILE = re.compile(r"^app/(?:src|electron)/.+\.tsx?$")
_NOT_PRODUCTION = re.compile(r"(?:\.d\.ts|\.test\.tsx?|\.testkit\.tsx?)$|^app/src/test/")


class ExceptionsError(ValueError):
    pass


def tracked_files(root: Path) -> list[str]:
    # Untracked files count: a new function is measured before it is committed.
    out = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        check=True,
        capture_output=True,
    ).stdout
    return [path for path in out.decode("utf-8").split("\0") if path]


def is_production_file(path: str) -> bool:
    return bool(_SOURCE_FILE.match(path)) and not _NOT_PRODUCTION.search(path)


def measure_functions(root: Path) -> dict[str, int]:
    files = [path for path in tracked_files(root) if is_production_file(path) and (root / path).is_file()]
    result = subprocess.run(
        ["node", str(MEASURER), str(root)],
        input="\n".join(files),
        capture_output=True,
        encoding="utf-8",
        check=False,
    )
    if result.returncode != 0:
        raise ExceptionsError(
            f"the measurer failed (exit {result.returncode}); it needs `pnpm install` in app/:\n"
            f"{result.stderr.strip()}"
        )
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise ExceptionsError(f"the measurer printed something other than JSON: {error}") from None


def parse_exceptions(raw: str, source: str) -> dict[str, int]:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ExceptionsError(f"{source}: not JSON: {error}") from None
    if not isinstance(data, dict) or set(data) != {"functions"} or not isinstance(data["functions"], dict):
        raise ExceptionsError(f"{source}: expected exactly the key functions, holding an object")
    for key, size in data["functions"].items():
        if not isinstance(size, int) or isinstance(size, bool) or size <= LINE_CAP:
            raise ExceptionsError(
                f"{source}: {key}: the recorded size must be a whole number over the cap of {LINE_CAP}"
            )
    return data["functions"]


def size_finding(size: int, recorded: int | None) -> str | None:
    if recorded is None:
        if size > LINE_CAP:
            return f"{size} lines, over the cap of {LINE_CAP}: split it, do not list it"
        return None
    if size > recorded:
        return f"{size} lines, over its recorded {recorded}: an exception only shrinks"
    if size <= LINE_CAP:
        return f"stale exception: {size} lines (recorded {recorded}) is within the cap of {LINE_CAP}, delete the entry"
    return None


def function_findings(sizes: dict[str, int], exceptions: dict[str, int]) -> list[tuple[str, str]]:
    found = []
    for key, size in sorted(sizes.items()):
        finding = size_finding(size, exceptions.get(key))
        if finding:
            found.append((key, finding))
    found += [
        (key, "has an exception but no such function exists (renamed, moved or deleted), delete the entry")
        for key in sorted(exceptions)
        if key not in sizes
    ]
    return found


def raised_entries(exceptions: dict[str, int], baseline: dict[str, int]) -> list[tuple[str, str]]:
    found = []
    for key, size in sorted(exceptions.items()):
        base = baseline.get(key)
        if base is None:
            found.append((key, f"is a new exception at {size} lines: a function over the cap is split, not listed"))
        elif size > base:
            found.append((key, f"exception raised from {base} to {size}"))
    return found


def seed(sizes: dict[str, int]) -> dict:
    return {"functions": {key: size for key, size in sorted(sizes.items()) if size > LINE_CAP}}


def dump(exceptions: dict) -> str:
    return json.dumps(exceptions, indent=2) + "\n"


def measured_enough(sizes: dict[str, int], root: Path) -> dict[str, int]:
    if len(sizes) < MIN_FUNCTIONS:
        raise ExceptionsError(
            f"measured {len(sizes)} functions under {root}, fewer than {MIN_FUNCTIONS}: "
            "the root, the file pattern or the measurer is wrong"
        )
    return sizes


def lint(root: Path, baseline: dict[str, int] | None) -> list[str]:
    exceptions_path = root / EXCEPTIONS_PATH
    exceptions = parse_exceptions(exceptions_path.read_text(encoding="utf-8"), exceptions_path.name)
    sizes = measured_enough(measure_functions(root), root)
    problems = function_findings(sizes, exceptions)
    if baseline is not None:
        problems += raised_entries(exceptions, baseline)
    return [f"{key}: {finding}" for key, finding in problems]


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--measure", action="store_true")
    args = parser.parse_args(argv)

    try:
        baseline = None
        if args.baseline:
            baseline = parse_exceptions(args.baseline.read_text(encoding="utf-8"), "baseline")
        if args.measure:
            sizes = measured_enough(measure_functions(args.root), args.root)
            sys.stdout.write(dump(seed(sizes)))
            return 0
        report = lint(args.root, baseline)
    except (ExceptionsError, OSError, subprocess.CalledProcessError) as error:
        print(f"function-size-lint: {error}", file=sys.stderr)
        return 2

    if not report:
        return 0
    print("\n".join(report))
    print(
        f"\nfunction-size-lint: {len(report)} finding(s). "
        "The cap and the exceptions file: scripts/function-size-lint.py, CONTRIBUTING.md."
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

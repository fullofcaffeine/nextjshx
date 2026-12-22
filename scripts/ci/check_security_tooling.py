#!/usr/bin/env python3
"""Fail closed when leak-prevention or CI supply-chain policy drifts."""

from __future__ import annotations

import fnmatch
import hashlib
import json
import re
import stat
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_ROOT = ROOT / ".github/workflows"
WORKFLOW = WORKFLOW_ROOT / "governance.yml"
DEPENDABOT = ROOT / ".github/dependabot.yml"
INSTALLER = ROOT / "scripts/ci/install-gitleaks.sh"
BEADS_INSTALLER = ROOT / "scripts/ci/install-beads.sh"
BEADS_TOOLCHAIN_PIN = ROOT / ".beads-toolchain"
GITLEAKS_CONFIG = ROOT / ".gitleaks.toml"
PACKAGE = ROOT / "package.json"
LICENSE = ROOT / "LICENSE"
HAXERC = ROOT / ".haxerc"
GENES_LOCK = ROOT / "haxe_libraries/genes-ts.hxml"
HELDER_LOCK = ROOT / "haxe_libraries/helder.set.hxml"
EXPECTED_ACTIONS = {
    "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node": "820762786026740c76f36085b0efc47a31fe5020",
    "actions/setup-go": "d8cbb8045d7f43706b9177cceb36c1f91a6644d5",
}
EXPECTED_GITLEAKS_VERSION = "8.30.0"
EXPECTED_BEADS_VERSION = "1.1.0"
EXPECTED_BEADS_COMMIT = "7eb428cde13c6d2c4743a76533be8df2d418aff5"
EXPECTED_BEADS_SCHEMA = "59"
EXPECTED_BEADS_CLIENT = f"nextjshx-{EXPECTED_BEADS_COMMIT[:12]}"
EXPECTED_BEADS_BINARY_SHA256 = (
    "4be7d87bd0d347a43f2e57df8c9970841a451332fd9080bfe9616919646e5aa9"
)
EXPECTED_BEADS_ARCHIVE_SHA256 = (
    "c2903ff26ca0554a1edf0551094ec4ce30ccfd1595aa746944633995f2801ec6"
)
# The go line of go.mod at EXPECTED_BEADS_COMMIT. The nightly beads-reader
# job sets up exactly this Go, and GOTOOLCHAIN=local refuses any other.
EXPECTED_BEADS_GO_VERSION = "1.26.5"
# The remedy after a published Beads secret (nxhx-s8y.1.125). The pushed Dolt
# history keeps every value, so removal from Beads unpublishes nothing.
# scripts/beads/push-safe.sh prints this sentence after a post-push finding,
# and SECURITY.md says it after the post-push scan and after the limits.
BEADS_REMEDY = (
    "Rotation is the remedy: removing a secret from Beads does not unpublish "
    "it, because the published Dolt history keeps it."
)
EXPECTED_FORMATTER_VERSION = "1.18.0"
EXPECTED_HAXE_VERSION = "4.3.7"
EXPECTED_GENES_TOOLING_VERSION = "0.5.0"
EXPECTED_GENES_TOOLING_URL = (
    "https://github.com/fullofcaffeine/genes-ts/releases/download/"
    "tooling-v0.5.0/genes-ts-tooling-0.5.0.tgz"
)
EXPECTED_GENES_TOOLING_INTEGRITY = (
    "sha512-x3db9dMduNOyP4BEeqLlTmujsnDfUcjQjoZiH3LOwRgrIB1Ti8EINHhaVnQX9e6n"
    "ZFgnaIoG7P0fWhLAahlT+w=="
)
EXPECTED_GENES_VERSION = "2.7.3"
EXPECTED_GENES_COMMIT = "c708b944889dcf5ca4b09b3012e7b85d95cf690c"
EXPECTED_HELDER_VERSION = "0.3.1"
EXPECTED_LICENSE = "MIT"
EXPECTED_LICENSE_SHA256 = (
    "4b94a669679494329eee1795ae314c7d433f5fa341194c4c6a9ab30906ec0f99"
)
# Each override forces one version of a transitive dependency. brace-expansion
# and fast-uri are development-only: their overrides answer dev-only
# advisories, and commit db565f3 (nxhx-s8y.1.10) moved both to patched
# versions after the old pins were themselves vulnerable. CI's security:audit
# omits development dependencies, so it cannot see a bad dev-only override.
# Dependabot updates override versions but does not remove an override that
# is no longer needed. The blocking owner of these two overrides is the
# release audit, security:audit:full, which public:preflight runs.
# brace-expansion has one rule for each major version in use: ESLint 9, which
# only the tests install, needs version 1. Do not nest a rule below a package
# name instead: npm 10 and npm 11 read such rules differently, and then
# `npm ci` fails with one of them (nxhx-s8y.6.8).
EXPECTED_OVERRIDES = (
    "@reduxjs/toolkit",
    "@typescript/old",
    "brace-expansion@^1",
    "brace-expansion@^5",
    "fast-uri",
    "nanoid",
    "postcss",
    "sharp",
)
ROOT_TEST_COMMAND = (
    "npm run test:support-matrix && npm run test:architecture && "
    "npm run test:security-tooling && "
    "npm run test:harness && npm run test:example:mixed-adoption && "
    "npm run test:fixture && npm run test:example:todoapp && "
    "npm run test:showcases"
)
PUBLIC_PREFLIGHT_COMMAND = (
    "npm run format:haxe:check && npm run lint:whitespace && "
    "npm run security:gitleaks && npm run test:beads-reader && "
    "npm run security:beads-history && "
    "npm run security:audit:full && npm test"
)
# Exact script bodies for the commands that guard secrets and publication,
# and for the entry points CI calls. Without these pins, an alias such as
# beads:push could be changed to skip its scans, or test:harness could be
# emptied, and every other check would still pass. public:preflight is the
# release gate until the release workflow owns it. Both audits run
# scripts/security/audit-lockfiles.mjs over every tracked lockfile, and
# validate_dependency_audit pins the policy inside it: CI's security:audit
# checks production dependencies at high severity; security:audit:full, which
# public:preflight runs, is the blocking owner of the whole tree, development
# tools included. test:smoke is what pre-push runs.
#
# The rest are the root scripts that CI reaches. loop.validate trusts their
# names when it decides that a lane runs in CI, so a pin keeps an emptied body
# from making a lane look covered. scripts/testing/test-lanes.test.mjs fails
# when ciReachedScripts in scripts/testing/test-lanes.mjs reaches a script
# that has no pin here. Lane scripts that test:harness runs by group (such as
# test:snapshots) are not pinned: test:harness itself is, and reviewers own
# what each lane script runs.
PINNED_SCRIPTS = (
    ("public:preflight", PUBLIC_PREFLIGHT_COMMAND),
    ("test", ROOT_TEST_COMMAND),
    ("format:haxe:check", "bash scripts/lint/hx_format_guard.sh"),
    ("lint:whitespace", "bash scripts/lint/whitespace_guard.sh --tracked"),
    ("security:audit", "node scripts/security/audit-lockfiles.mjs"),
    ("security:audit:full", "node scripts/security/audit-lockfiles.mjs --full"),
    ("security:gitleaks", "bash scripts/security/run-gitleaks.sh"),
    ("security:gitleaks:staged", "bash scripts/security/run-gitleaks.sh --staged"),
    # The release gate scans every decoded Beads record and ignores the
    # clean-result cache that pre-push and beads:push use.
    ("security:beads-history", "bash scripts/security/run-beads-gitleaks.sh --full"),
    ("beads:push", "bash scripts/beads/push-safe.sh"),
    # The real pinned reader against a scratch Dolt database. It needs the
    # Go build of npm run beads:install-pinned, so public:preflight runs it,
    # before the release scan of the real Beads data that trusts the reader.
    ("test:beads-reader", "node --test scripts/security/beads-reader.test.mjs"),
    # The security.beads-reader lane: a fresh build with install-beads.sh in a
    # temporary folder, then test:beads-reader against it. The nightly
    # beads-reader job runs it (nxhx-s8y.1.128).
    ("test:beads-reader:fresh-build", "bash scripts/security/beads-reader-fresh-build.sh"),
    ("beads:install-pinned", "bash scripts/ci/install-beads.sh --install-dir .cache/beads-bin"),
    ("hooks:install", "bash scripts/hooks/install.sh"),
    ("test:harness", "node scripts/testing/test-lanes.mjs harness"),
    ("test:loop:validate", "node scripts/testing/test-lanes.mjs validate"),
    (
        "test:loop:self",
        "node scripts/testing/test-lanes.mjs self-test && "
        "node --test scripts/testing/test-lanes.test.mjs",
    ),
    ("test:example:mixed-adoption", "node scripts/examples/mixed-adoption.mjs verify"),
    (
        "test:security-tooling",
        "python3 scripts/ci/check_security_tooling.py && "
        "node --test scripts/security/run-beads-gitleaks.test.mjs "
        "scripts/security/audit-lockfiles.test.mjs scripts/ci/retry.test.mjs "
        "scripts/ci/check_security_tooling.test.mjs",
    ),
    ("test:support-matrix", "node scripts/compat/support-matrix.mjs check"),
    ("test:smoke", "node scripts/testing/test-lanes.mjs smoke"),
    ("test:architecture", "python3 scripts/ci/check_architecture_docs.py"),
    ("test:showcases", "node scripts/examples/showcases.mjs verify"),
    (
        "test:example:todoapp",
        "npm run test:example:todoapp:build && npm run test:example:todoapp:smoke && "
        "npm run test:example:todoapp:e2e && npm run test:example:todoapp:dev",
    ),
    ("test:example:todoapp:build", "node scripts/examples/todoapp-next.mjs verify"),
    ("test:example:todoapp:smoke", "node scripts/examples/todoapp-next.mjs smoke"),
    (
        "test:example:todoapp:e2e",
        "playwright test tests/e2e/todoapp-next.spec.mjs --config playwright.config.mjs",
    ),
    ("test:example:todoapp:dev", "node scripts/examples/todoapp-next.mjs dev"),
    ("test:twin:field-ledger", "node scripts/benchmarks/twins.mjs field-ledger"),
    ("test:twin:commerce", "node scripts/benchmarks/twins.mjs commerce"),
    (
        "test:fixture",
        "npm run test:fixture:next-stable && npm run test:fixture:next-stable:smoke",
    ),
    ("test:fixture:next-stable", "npm run test:fixture:next-stable:turbopack"),
    (
        "test:fixture:next-stable:primary",
        "npm run test:fixture:next-stable:turbopack && npm run test:fixture:next-stable:smoke",
    ),
    (
        "test:fixture:next-stable:matrix",
        "npm run test:fixture:next-stable:turbopack && npm run test:fixture:next-stable:smoke && "
        "npm run test:fixture:next-stable:webpack && npm run test:fixture:next-stable:smoke",
    ),
    ("test:fixture:next-stable:turbopack", "node scripts/fixtures/next-stable.mjs verify --turbopack"),
    ("test:fixture:next-stable:webpack", "node scripts/fixtures/next-stable.mjs verify --webpack"),
    ("test:fixture:next-stable:smoke", "node scripts/fixtures/next-stable.mjs smoke"),
    ("drift:next:stable", "node scripts/bindings/next-compatibility.mjs stable"),
)
REQUIRED_IGNORES = {
    "node_modules/",
    ".next/",
    "src-gen/",
    "examples/showcase-*/public/styles.css",
    "examples/mixed-adoption/public/styles.css",
    "examples/todoapp-next/public/styles.css",
    "next-env.d.ts",
    "*.tsbuildinfo",
    "dist/",
    "coverage/",
    ".cache/",
    ".beads.gate.lock",
    ".env",
    ".env.*",
    "!.env.example",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".aws/",
    ".gnupg/",
    ".ssh/",
    "credentials.json",
    "service-account*.json",
    "id_rsa",
    "id_ed25519",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.jks",
    "*.keystore",
    ".claude/settings.local.json",
}


class SecurityToolingFailure(RuntimeError):
    pass


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        try:
            label = path.relative_to(ROOT)
        except ValueError:
            label = path
        raise SecurityToolingFailure(f"cannot read {label}: {error}") from error


def read_json(path: Path) -> dict[str, object]:
    try:
        value = json.loads(read_text(path))
    except json.JSONDecodeError as error:
        raise SecurityToolingFailure(f"invalid JSON in {path.name}: {error}") from error
    if not isinstance(value, dict):
        raise SecurityToolingFailure(f"{path.name} must contain a JSON object")
    return value


def require_executable(relative: str) -> None:
    path = ROOT / relative
    try:
        mode = path.stat().st_mode
    except OSError as error:
        raise SecurityToolingFailure(f"cannot stat {relative}: {error}") from error
    if not stat.S_ISREG(mode) or mode & stat.S_IXUSR == 0:
        raise SecurityToolingFailure(f"{relative} must be an executable regular file")


def extract(source: str, pattern: str, label: str) -> str:
    match = re.search(pattern, source)
    if match is None:
        raise SecurityToolingFailure(f"missing {label}")
    return match.group(1)


def validate_installer() -> tuple[str, str]:
    source = read_text(INSTALLER)
    version = extract(
        source, r'readonly GITLEAKS_VERSION="([^"]+)"', "Gitleaks version pin"
    )
    digest = extract(
        source, r'readonly GITLEAKS_SHA256="([0-9a-f]+)"', "Gitleaks digest pin"
    )
    if version != EXPECTED_GITLEAKS_VERSION:
        raise SecurityToolingFailure(
            f"Gitleaks installer must pin {EXPECTED_GITLEAKS_VERSION}, found {version}"
        )
    if re.fullmatch(r"[0-9a-f]{64}", digest) is None:
        raise SecurityToolingFailure("Gitleaks SHA-256 must contain 64 hex digits")
    required_url = (
        'readonly GITLEAKS_DOWNLOAD_URL="https://github.com/gitleaks/gitleaks/'
        'releases/download/v${GITLEAKS_VERSION}/${GITLEAKS_ASSET}"'
    )
    if required_url not in source:
        raise SecurityToolingFailure("Gitleaks must download from its pinned release URL")
    if source.index("actual_sha256=") > source.index('tar -xzf "$archive"'):
        raise SecurityToolingFailure("Gitleaks bytes must be verified before extraction")

    with tempfile.TemporaryDirectory(prefix="nextjshx-security-tooling-") as directory:
        temp_root = Path(directory)
        tampered = temp_root / "tampered.tar.gz"
        destination = temp_root / "bin"
        tampered.write_bytes(b"not the reviewed Gitleaks archive")
        result = subprocess.run(
            [
                "bash",
                str(INSTALLER),
                "--archive",
                str(tampered),
                "--install-dir",
                str(destination),
            ],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode == 0 or "checksum mismatch" not in result.stderr:
            raise SecurityToolingFailure("tampered Gitleaks archive was not rejected")
        if (destination / "gitleaks").exists():
            raise SecurityToolingFailure("tampered bytes reached the install path")
    return version, digest


def validate_beads_installer() -> None:
    source = read_text(BEADS_INSTALLER)
    for fragment in (
        f'readonly BEADS_VERSION="{EXPECTED_BEADS_VERSION}"',
        f'readonly BEADS_COMMIT="{EXPECTED_BEADS_COMMIT}"',
        f'readonly BEADS_ARCHIVE_SHA256="{EXPECTED_BEADS_ARCHIVE_SHA256}"',
        'readonly BEADS_BUILD_LABEL="nextjshx-pinned"',
        'CGO_ENABLED=1 GOFLAGS=-tags=gms_pure_go go build',
        '-trimpath',
        "-X main.Commit=$BEADS_COMMIT",
        'install -m 0755 "$binary" "$install_dir/bd"',
        # The Beads scan's reader is built from the same verified tree, after
        # bd, with no module that the pinned go.sum does not hold, and is
        # stamped with the SHA-256 of its source.
        'READER_SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/beads/reader/main.go"',
        'cp "$READER_SOURCE" "$source_dir/cmd/nextjshx-beads-reader/main.go"',
        'CGO_ENABLED=1 GOFLAGS="-tags=gms_pure_go -mod=readonly" go build',
        '-ldflags="-X main.sourceSHA256=$reader_sha256"',
        'expected_reader="nextjshx-beads-reader source-sha256 $reader_sha256"',
        'install -m 0755 "$reader" "$install_dir/beads-reader"',
    ):
        if fragment not in source:
            raise SecurityToolingFailure(
                f"pinned Beads installer lost required behavior: {fragment}"
            )
    if source.index('actual_sha256=') > source.index('tar -xzf "$archive"'):
        raise SecurityToolingFailure(
            "Beads source bytes must be verified before extraction"
        )
    if source.index("./cmd/bd") > source.index('cp "$READER_SOURCE"'):
        raise SecurityToolingFailure(
            "bd must be built before the reader is added to the Beads source tree"
        )

    with tempfile.TemporaryDirectory(prefix="nextjshx-beads-tooling-") as directory:
        temp_root = Path(directory)
        tampered = temp_root / "tampered.tar.gz"
        destination = temp_root / "bin"
        tampered.write_bytes(b"not the reviewed Beads source archive")
        result = subprocess.run(
            [
                "bash",
                str(BEADS_INSTALLER),
                "--archive",
                str(tampered),
                "--install-dir",
                str(destination),
            ],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode == 0 or "checksum mismatch" not in result.stderr:
            raise SecurityToolingFailure("tampered Beads source archive was not rejected")
        if (destination / "bd").exists():
            raise SecurityToolingFailure(
                "tampered Beads source unexpectedly produced a binary"
            )

        # A cached archive is verified again on each use; another checksum
        # fails the install instead of falling back to a download.
        cache = temp_root / "cache"
        cache.mkdir()
        cached = cache / f"beads-{EXPECTED_BEADS_COMMIT}.tar.gz"
        cached.write_bytes(b"not the reviewed Beads source archive")
        result = subprocess.run(
            [
                "bash",
                str(BEADS_INSTALLER),
                "--archive-cache",
                str(cache),
                "--install-dir",
                str(destination),
            ],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode == 0 or "checksum mismatch" not in result.stderr:
            raise SecurityToolingFailure(
                "tampered cached Beads source archive was not rejected"
            )
        if (destination / "bd").exists():
            raise SecurityToolingFailure(
                "tampered cached Beads source unexpectedly produced a binary"
            )


def validate_beads_toolchain_pin() -> None:
    entries: dict[str, str] = {}
    for line_number, raw_line in enumerate(
        read_text(BEADS_TOOLCHAIN_PIN).splitlines(), start=1
    ):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise SecurityToolingFailure(
                f".beads-toolchain:{line_number} must contain key=value"
            )
        key, value = line.split("=", 1)
        if key in entries:
            raise SecurityToolingFailure(f".beads-toolchain repeats {key}")
        entries[key] = value

    expected = {
        "format": "1",
        "client": EXPECTED_BEADS_CLIENT,
        "schema": EXPECTED_BEADS_SCHEMA,
        "sha256": EXPECTED_BEADS_BINARY_SHA256,
        "identity": (
            f"bd version {EXPECTED_BEADS_VERSION} "
            f"(nextjshx-pinned: main@{EXPECTED_BEADS_COMMIT[:12]})"
        ),
    }
    if entries != expected:
        raise SecurityToolingFailure(
            ".beads-toolchain must select the exact reviewed NextJsHx Beads client"
        )


def workflow_files() -> list[Path]:
    try:
        children = list(WORKFLOW_ROOT.iterdir())
    except OSError as error:
        raise SecurityToolingFailure(f"cannot list workflows: {error}") from error
    return sorted(
        (path for path in children if path.suffix in {".yml", ".yaml"}),
        key=lambda path: path.name.encode("utf-8"),
    )


def validate_workflows() -> int:
    action_count = 0
    for path in workflow_files():
        source = read_text(path)
        if "pull_request_target:" in source:
            raise SecurityToolingFailure(
                f"{path.name} must not run untrusted changes with pull_request_target"
            )
        if "write-all" in source or "id-token: write" in source:
            raise SecurityToolingFailure(
                f"{path.name} broadened workflow authority without a reviewed need"
            )
        for line_number, line in enumerate(source.splitlines(), start=1):
            match = re.match(r"^\s*uses:\s*([^\s#]+)", line)
            if match is None or match.group(1).startswith("./"):
                continue
            action = match.group(1)
            if "@" not in action:
                raise SecurityToolingFailure(
                    f"{path.name}:{line_number} external action has no revision"
                )
            name, revision = action.rsplit("@", 1)
            if re.fullmatch(r"[0-9a-f]{40}", revision) is None:
                raise SecurityToolingFailure(
                    f"{path.name}:{line_number} external action must use a full commit SHA"
                )
            expected = EXPECTED_ACTIONS.get(name)
            if expected is None:
                raise SecurityToolingFailure(
                    f"{path.name}:{line_number} {name} is not in the reviewed registry"
                )
            if revision != expected:
                raise SecurityToolingFailure(
                    f"{path.name}:{line_number} {name} drifted from its reviewed commit"
                )
            action_count += 1

    workflow = read_text(WORKFLOW)
    # Least-privilege permissions, the full-history secret scan, the pinned
    # formatter, and the commands that run each real gate. Job names and step
    # wording may change freely.
    required_fragments = (
        "permissions:\n  contents: read",
        # Each trigger keeps its own concurrency group, so a push cannot
        # replace a pending nightly run. For a pull request the ref is
        # refs/pull/<number>/merge, so each pull request has its own group and
        # a newer push cancels its older run; a started run for main is never
        # cancelled.
        "concurrency:\n"
        "  group: governance-${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}\n"
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n",
        "bash scripts/ci/install-gitleaks.sh --install-dir",
        "bash scripts/security/run-gitleaks.sh",
        (
            "bash scripts/ci/retry.sh npx --no-install haxelib install formatter "
            f"{EXPECTED_FORMATTER_VERSION} --quiet"
        ),
        "npm run security:audit\n",
        "npm run test:security-tooling",
        "npm run test:support-matrix",
        "npm run test:react-lint --workspace @nextjshx/cli-internal",
        "npm run test:harness",
        "npm run test:loop:validate",
        # The newline makes these whole commands, not prefixes of longer
        # script names such as test:example:mixed-adoption:source.
        "npm run test:loop:self\n",
        "npm run test:example:mixed-adoption\n",
        "test:fixture:next-stable:turbopack",
        "test:fixture:next-stable:webpack",
        "npm run test:fixture:next-stable:smoke",
        "npm run drift:next:stable",
        "npm run test:showcases",
        "npm run test:example:todoapp",
        "  governance-result:\n",
    )
    for fragment in required_fragments:
        if fragment not in workflow:
            raise SecurityToolingFailure(
                "governance workflow lost required guard: " + fragment.strip()
            )
    # Every nightly job needs this trigger. Without it they all stop, and no
    # run turns red. The time of day may change.
    if not re.search(r'(?m)^  schedule:\n    - cron: "[^"\n]+"$', workflow):
        raise SecurityToolingFailure(
            "governance workflow lost its nightly schedule: write it as `schedule:` "
            'and then `- cron: "..."`, in double quotes and with no comment'
        )
    # Only the top-level block above may set concurrency. A job's own block,
    # for example with cancel-in-progress: true, could cancel a started run
    # of main (nxhx-s8y.1.59).
    for line_number, line in enumerate(workflow.splitlines(), start=1):
        if re.match(r"[ \t]+(?:- )?concurrency[ \t]*:", line):
            raise SecurityToolingFailure(
                f"{WORKFLOW.name}:{line_number} sets a job-level concurrency block; "
                "only the top-level concurrency block may exist"
            )

    # Two jobs need the full history: the secret scan reads every revision,
    # and the diagnostics inventory (in the harness) compares its baseline
    # with every earlier version. The nightly release watch must not turn the
    # run red, even when its install fails, so the whole job continues on
    # error; its step-level continue-on-error does not cover the install.
    # Each line must be a whole line, with its YAML indentation, once trailing
    # spaces and tabs are trimmed. So a commented-out line, an appended
    # `|| true`, or a key at another level (a step's continue-on-error in
    # place of the job's) fails. This does not prove what YAML structure
    # holds the line: reviewers own that.
    for job_id, required_lines in (
        (
            "secret-scan",
            ("          fetch-depth: 0", "        run: bash scripts/security/run-gitleaks.sh"),
        ),
        ("baseline-test-harness", ("          fetch-depth: 0", "        run: npm run test:harness")),
        ("stable-release-watch", ("    continue-on-error: true",)),
        # CI's other audit omits moderate advisories and development tools,
        # which still block a release. The nightly run shows them in time.
        (
            "full-dependency-audit",
            (
                "    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
                "        run: npm run security:audit:full",
            ),
        ),
        # The fresh Beads build uses the exact Go of the pinned go.mod, and no
        # Go cache: nothing would check cached build output again.
        (
            "beads-reader",
            (
                "      GOTOOLCHAIN: local",
                f'          go-version: "{EXPECTED_BEADS_GO_VERSION}"',
                "          cache: false",
                "        run: npm run test:beads-reader:fresh-build",
            ),
        ),
    ):
        job = re.search(
            rf"(?ms)^  {re.escape(job_id)}:\n(.*?)(?=^  [A-Za-z0-9_-]+:\n|\Z)", workflow
        )
        lines = set() if job is None else {line.rstrip(" \t") for line in job.group(1).split("\n")}
        for required in required_lines:
            if required not in lines:
                raise SecurityToolingFailure(
                    f"governance job {job_id} lost required line: {required.strip()}"
                )
        # The full audit has one purpose: to fail on a finding. Its sibling,
        # the release watch, continues on error, so that line is easy to copy.
        if job_id == "full-dependency-audit":
            for line in sorted(lines):
                if re.match(r"[ \t]+(?:- )?continue-on-error[ \t]*:|[ \t]{6,}(?:- )?if[ \t]*:", line):
                    raise SecurityToolingFailure(
                        f"governance job {job_id} must fail on a finding; remove: {line.strip()}"
                    )

    dependabot = read_text(DEPENDABOT)
    for ecosystem in ("package-ecosystem: npm", "package-ecosystem: github-actions"):
        if ecosystem not in dependabot:
            raise SecurityToolingFailure(f"Dependabot lost {ecosystem}")
    # Automatic rebases made each push to main start a full Governance run on
    # every open Dependabot pull request, and main's run waited behind them.
    # Dependabot now rebases only on request (SECURITY.md). The entries use the
    # layout that dependabot_npm_directories reads.
    entries = re.split(r"(?m)^  - (?=package-ecosystem:)", dependabot)[1:]
    if len(entries) != dependabot.count("package-ecosystem:"):
        raise SecurityToolingFailure(
            "dependabot.yml entries must be two-space list items that start with package-ecosystem"
        )
    for entry in entries:
        strategies = re.findall(r"(?m)^    rebase-strategy:[ \t]*(.*?)[ \t]*$", entry)
        if strategies != ["disabled"]:
            raise SecurityToolingFailure(
                f"Dependabot entry {entry.splitlines()[0]} must set rebase-strategy: disabled once"
            )
    return action_count


# The only workflow commands that may name lix or haxelib. Each one runs a
# Haxe download through scripts/ci/retry.sh.
RETRIED_DOWNLOADS = (
    "bash scripts/ci/retry.sh npx --no-install lix download",
    (
        "bash scripts/ci/retry.sh npx --no-install haxelib install formatter "
        f"{EXPECTED_FORMATTER_VERSION} --quiet"
    ),
)


def indent_of(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def validate_download_retries() -> int:
    """Each Lix or haxelib download in the governance workflow runs through
    scripts/ci/retry.sh. Lix tries a download only once, and haxelib 4.1.1
    (the version in the pinned Haxe) tries a library file 3 times, 1 second
    apart, so one network error failed a whole job (governance run
    47282293964). This is a reliability rule, not a security gate: a failed
    download still fails the job after the last attempt.

    A workflow line that names lix or haxelib, other than a comment or a step
    name, must be exactly one of RETRIED_DOWNLOADS, after `run:` or `- run:`.
    It must also stay one shell line: a one-line `run:` with no deeper line
    after it, or a line of a literal `run: |` block. A folded block or a
    deeper line would join the next line to the command. The rule reads
    lines, not YAML or shell: reviewers own the other ways to hide a
    download, such as a variable that holds the word lix."""
    lines = read_text(WORKFLOW).splitlines()
    content = [
        index
        for index, line in enumerate(lines)
        if line.strip() != "" and not line.strip().startswith("#")
    ]
    downloads = 0
    for index in content:
        line = lines[index]
        text = line.strip()
        if re.match(r"(?:- )?name:", text) or re.search(r"(?i)\b(?:lix|haxelib)\b", text) is None:
            continue
        one_line = re.fullmatch(r"(- )?run:[ \t]*(.*)", text)
        command = text if one_line is None else one_line.group(2).strip()
        if command not in RETRIED_DOWNLOADS:
            raise SecurityToolingFailure(
                f"{WORKFLOW.name}:{index + 1} names lix or haxelib but is not exactly "
                f"a retried download command: {text}"
            )
        later = [other for other in content if other > index]
        if one_line is not None:
            key_indent = indent_of(line) + (2 if one_line.group(1) else 0)
            joined = bool(later) and indent_of(lines[later[0]]) > key_indent
        else:
            earlier = [other for other in content if other < index and indent_of(lines[other]) < indent_of(line)]
            header = lines[earlier[-1]].strip() if earlier else ""
            joined = re.fullmatch(r"(?:- )?run:[ \t]*\|-?", header) is None
        if joined:
            raise SecurityToolingFailure(
                f"{WORKFLOW.name}:{index + 1} must keep the retried download on its own line, "
                f"in a one-line run: or a run: | block: {text}"
            )
        downloads += 1
    if downloads == 0:
        raise SecurityToolingFailure(
            f"{WORKFLOW.name} has no Lix download through scripts/ci/retry.sh"
        )

    # node --test passes a file with no tests, so require the cases that prove
    # the retry policy and that the last failure still fails.
    retry_tests = read_text(ROOT / "scripts/ci/retry.test.mjs")
    for fragment in (
        'test("a command that succeeds at once runs once and never waits"',
        'test("a command that fails twice and then succeeds passes after the 10 s and 30 s waits"',
        'test("a command that always fails exits with its own status after three attempts and keeps its error in the log"',
        'test("on GitHub Actions each retry writes a warning for the run summary"',
        'test("no command is a usage error, not a pass"',
    ):
        if fragment not in retry_tests:
            raise SecurityToolingFailure(
                f"download retry tests lost a required case: {fragment}"
            )
    return downloads


def validate_gitleaks_config() -> None:
    try:
        config = tomllib.loads(read_text(GITLEAKS_CONFIG))
    except tomllib.TOMLDecodeError as error:
        raise SecurityToolingFailure(f"invalid .gitleaks.toml: {error}") from error
    if config.get("minVersion") != EXPECTED_GITLEAKS_VERSION:
        raise SecurityToolingFailure("Gitleaks config must reject older scanner semantics")
    if config.get("extend") != {"useDefault": True}:
        raise SecurityToolingFailure("Gitleaks must retain the complete default rule set")
    if "allowlist" in config or "rules" in config:
        raise SecurityToolingFailure(
            "the initial public baseline must not contain secret-scan exceptions"
        )


def validate_hook_wiring() -> None:
    # Each command must be a whole line once spaces and tabs are trimmed, so a
    # commented-out command, an appended `|| true`, or extra arguments fail.
    # This does not prove the line runs: reviewers own the control flow
    # around it, such as an early `exit 0`.
    for hook, commands in (
        (
            "pre-commit",
            (
                "set -euo pipefail",
                'BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"',
                'node "$ROOT_DIR/scripts/testing/test-lanes.mjs" check-staged',
                'bash "$ROOT_DIR/scripts/lint/hx_format_guard.sh" --tool-only',
                'bash "$ROOT_DIR/scripts/lint/local_path_guard_staged.sh"',
                'node "$ROOT_DIR/scripts/compat/support-matrix.mjs" check-staged',
                'bash "$ROOT_DIR/scripts/lint/whitespace_guard.sh" --staged',
                'jq empty "$json_file"',
                'bash "$ROOT_DIR/scripts/security/run-gitleaks.sh" --staged',
                'node "$ROOT_DIR/scripts/testing/test-lanes.mjs" changed --staged --hook',
            ),
        ),
        (
            "pre-push",
            (
                "set -euo pipefail",
                'bash "$ROOT_DIR/scripts/security/run-gitleaks.sh"',
                'bash "$ROOT_DIR/scripts/security/run-beads-gitleaks.sh"',
                'python3 "$ROOT_DIR/scripts/ci/check_security_tooling.py"',
                'npm --prefix "$ROOT_DIR" run test:smoke',
                # The ownPathsOnly lanes, such as security.beads-reader, whose
                # paths the pushed commits change (nxhx-s8y.1.128).
                'PUSHED_REFS="$(cat)"',
                'printf \'%s\\n\' "$PUSHED_REFS" | node "$ROOT_DIR/scripts/testing/test-lanes.mjs" pre-push',
            ),
        ),
    ):
        # Split at newlines only: splitlines() would also split at characters
        # such as a form feed, which bash does not treat as a line end.
        lines = {
            line.strip(" \t")
            for line in read_text(ROOT / "scripts/hooks" / hook).split("\n")
        }
        for command in commands:
            if command not in lines:
                raise SecurityToolingFailure(
                    f"{hook} lost required command line: {command}"
                )

    pre_push = read_text(ROOT / "scripts/hooks/pre-push")
    if "--staged" in pre_push:
        raise SecurityToolingFailure("pre-push must scan full history, not staged content")

    # Hooks run only when they are executable, and the Beads wrappers start
    # the repository hooks only `if [ -x ... ]`, so a lost bit silently
    # disables the checks.
    for relative in (
        ".beads/hooks/pre-commit",
        ".beads/hooks/pre-push",
        "scripts/hooks/install.sh",
        "scripts/hooks/pre-commit",
        "scripts/hooks/pre-push",
        "scripts/beads/push-safe.sh",
        "scripts/ci/check_architecture_docs.py",
        "scripts/ci/install-gitleaks.sh",
        "scripts/ci/install-beads.sh",
        "scripts/ci/retry.sh",
        "scripts/lint/hx_format_guard.sh",
        "scripts/lint/local_path_guard_staged.sh",
        "scripts/lint/whitespace_guard.sh",
        "scripts/security/run-beads-gitleaks.sh",
        "scripts/security/run-gitleaks.sh",
    ):
        require_executable(relative)


def validate_haxe_format_scope() -> None:
    guard = read_text(ROOT / "scripts/lint/hx_format_guard.sh")
    for fragment in (
        'find "$ROOT_DIR/src" "$ROOT_DIR/test" "$ROOT_DIR/tests" "$ROOT_DIR/examples" "$ROOT_DIR/tools"',
        "-type f -name '*.hx'",
        "-not -path '*/.nextjshx/*'",
        "-not -path '*/src-gen/*'",
    ):
        if fragment not in guard:
            raise SecurityToolingFailure(
                f"Haxe formatter scope lost its authored/generated boundary: {fragment}"
            )


# The innermost command or process substitution, $(...), <(...), >(...), or
# `...`. Parentheses inside single quotes do not end it.
SHELL_SUBSTITUTION = re.compile(r"[$<>]\(((?:[^()']|'[^']*')*)\)|`([^`]*)`")
SHELL_QUOTED = re.compile(r"'[^']*'" + r'|"(?:[^"\\]|\\.)*"')
# A quoted string that is only bd or a path to bd, such as "bd" or '/x/bd'.
SHELL_QUOTED_BD = re.compile(r"""(['"])(?:[^\s'"]*/)?bd\1""")
SHELL_BD_WORD = re.compile(r"(?<![\w.$-])bd(?![\w.-])")


def shell_line_runs_bd(line: str) -> bool:
    """Whether one bash line names bd as a shell word outside quoted prose.

    The text of a quoted string and a trailing comment are prose, so they are
    dropped. Code inside a substitution runs even inside double quotes, so
    each substitution is checked as code of its own. A quoted bd or bd path
    is kept, because "bd" runs bd too. Any bd word that is left is a call or
    a name for one: after if, while, X=1, timeout 5, command -v, a path, a
    separator, or at the start of the line.
    """
    pieces = [line]
    while match := SHELL_SUBSTITUTION.search(pieces[0]):
        pieces.append(match.group(1) if match.group(1) is not None else match.group(2))
        pieces[0] = f"{pieces[0][: match.start()]}_{pieces[0][match.end() :]}"
    for piece in pieces:
        code = SHELL_QUOTED.sub(
            lambda quoted: quoted[0] if SHELL_QUOTED_BD.fullmatch(quoted[0]) else '""', piece
        )
        code = re.sub(r"(?:^|\s)#.*", "", code)
        if SHELL_BD_WORD.search(code):
            return True
    return False


def validate_secret_scan_wiring() -> None:
    """Beads hook wrappers run the repository hooks first and propagate their
    failures; the Git scan covers all refs and the Dolt data ref; the decoded
    Beads scan and the Beads publication preflight stay wired."""
    for hook_name, repository_hook in (
        ("pre-commit", "scripts/hooks/pre-commit"),
        ("pre-push", "scripts/hooks/pre-push"),
    ):
        source = read_text(ROOT / ".beads/hooks" / hook_name)
        managed_marker = "# --- BEGIN BEADS INTEGRATION"
        if repository_hook not in source:
            raise SecurityToolingFailure(
                f"active Beads {hook_name} wrapper lost repository checks"
            )
        if managed_marker not in source:
            raise SecurityToolingFailure(
                f"active Beads {hook_name} wrapper lost its managed section"
            )
        if 'PATH="$ROOT_DIR/.cache/beads-bin:$PATH"' not in source:
            raise SecurityToolingFailure(
                f"active Beads {hook_name} wrapper does not prefer the reviewed pinned bd"
            )
        if source.index(repository_hook) > source.index(managed_marker):
            raise SecurityToolingFailure(
                f"repository {hook_name} checks must run before the Beads-managed section"
            )
        if f'"$ROOT_DIR/{repository_hook}" "$@" || exit $?' not in source:
            raise SecurityToolingFailure(
                f"active Beads {hook_name} wrapper does not propagate repository-check failures"
            )

    git_scan = read_text(ROOT / "scripts/security/run-gitleaks.sh")
    for fragment in (
        f'readonly GITLEAKS_VERSION="{EXPECTED_GITLEAKS_VERSION}"',
        'readonly DOLT_REMOTE_REF="refs/dolt/data"',
        "ls-remote",
        "DOLT_REMOTE_REF:$DOLT_LOCAL_REF",
        'gitleaks git . --redact --log-opts="--all"',
    ):
        if fragment not in git_scan:
            raise SecurityToolingFailure(
                f"full-history scan lost required behavior: {fragment}"
            )

    beads_scan = read_text(ROOT / "scripts/security/run-beads-gitleaks.sh")
    for fragment in (
        f'readonly BEADS_COMMIT="{EXPECTED_BEADS_COMMIT}"',
        'readonly DEFAULT_BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"',
        "beads:install-pinned",
        # bd is asked, read-only, only where the database is and which commit
        # main has (the branch that beads:push publishes). The pinned reader,
        # built from the reader source in this checkout, reads that commit:
        # every table and commit message at every reachable commit
        # (nxhx-s8y.1.22). A reader failure refuses the scan.
        '"$BD_BIN" --readonly -C "$ROOT_DIR" "$@"',
        'readonly PUBLISHED_BRANCH="main"',
        'if [[ "${head%% *}" != "$PUBLISHED_BRANCH" ]]; then',
        'readonly DEFAULT_READER_BIN="$ROOT_DIR/.cache/beads-bin/beads-reader"',
        'readonly READER_SOURCE="$ROOT_DIR/scripts/beads/reader/main.go"',
        'expected_reader="nextjshx-beads-reader source-sha256 $(sha256_of "$READER_SOURCE")"',
        'if [[ "$reported_reader" != "$expected_reader" ]]; then',
        'bd_read context --json',
        'select(.backend == "dolt" and .dolt_mode == "embedded"',
        'if ! DOLT_METRICS_DISABLED=1 "$READER_BIN" scan --data-dir "$data_dir" '
        '--database "$database" --commit "$commit" >"$published"; then',
        "refusing a partial security scan",
        'echo "[beads-gitleaks] OK: scanned Dolt branch ${head%% *} at commit ${head#* }"',
        "mktemp",
        "gitleaks stdin",
        # The recorded clean state: --full ignores it, the Dolt commit and the
        # scanner, reader, and tool identities key it, and a malformed record
        # is not trusted. Gitleaks sees every distinct line byte for byte, as
        # units of at most 20,000 bytes that each end with a blank line, so
        # its 100,000-byte chunks (plus 25,000 bytes of look-ahead for a blank
        # line) never cut a unit; longer lines become overlapping windows.
        # scripts/security/run-beads-gitleaks.test.mjs proves the behavior;
        # these lines keep the test's subject from being removed.
        '--full) mode="full" ;;',
        "vc status --json",
        'readonly CACHE_DIR="$ROOT_DIR/.cache/beads-gitleaks"',
        '"$scanner_hash" "$reported_version" "$gitleaks_hash" "$config_hash"',
        '"$reported_bd_version" "$bd_hash" "$reported_reader" "$reader_hash" "$head"',
        "NR == 1 && length($0) == 64 && $0 !~ /[^0-9a-f]/ { key = $0 } "
        'END { if (NR != 1 || key == "") exit 1; print key }',
        "seen[$0]++ { next }",
        'length($0) <= 20000 { print; print ""; next }',
        "for (start = 1; ; start += 10000) {",
        "print substr($0, start, 20000)",
        "if (start + 19999 >= length($0)) break",
        "' \"$published\" >\"$decoded_history\"",
    ):
        if fragment not in beads_scan:
            raise SecurityToolingFailure(
                f"decoded Beads history scan lost required behavior: {fragment}"
            )
    # A bd call that skips bd_read would open Beads writable and let bd run
    # its maintenance writes (auto-backup, version tracking) during the scan.
    # Only these lines may name the bd binary, whatever the spelling
    # ($BD_BIN, ${BD_BIN}, or its path); bd_read is the only database call.
    allowed_bd_binary_lines = {
        'readonly DEFAULT_BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"',
        'BD_BIN="${NEXTJSHX_BD_BIN:-$DEFAULT_BD_BIN}"',
        'if [[ ! -x "$BD_BIN" ]]; then',
        'echo "[beads-gitleaks] ERROR: the reviewed Beads binary is missing: $BD_BIN" >&2',
        'reported_bd_version="$("$BD_BIN" version 2>/dev/null | tr -d \'\\r\\n\')"',
        '"$BD_BIN" --readonly -C "$ROOT_DIR" "$@"',
        'bd_hash="$(sha256_of "$BD_BIN")"',
    }
    # Every other bd is refused as well: a bd that names no path runs
    # whatever bd is first on PATH, and a path skips bd_read. This is a lint
    # for plain mistakes, not a proof, because shell can run bd in ways that
    # no line rule sees (a variable, eval, a function). The real guards are
    # the fixed lines above and the tests, which put a bd that always fails
    # first on PATH and a pinned bd that refuses a call without --readonly.
    for number, line in enumerate(beads_scan.splitlines(), start=1):
        code = line.strip()
        if not code or code.startswith("#") or code in allowed_bd_binary_lines:
            continue
        if re.search(r"BD_BIN|beads-bin/bd\b", code):
            raise SecurityToolingFailure(
                f"decoded Beads history scan names the bd binary outside bd_read on line {number}; use bd_read"
            )
        if shell_line_runs_bd(code):
            raise SecurityToolingFailure(
                f"decoded Beads history scan calls bd outside bd_read on line {number}; use bd_read"
            )

    # node --test passes a file with no tests, so an emptied test file would
    # still pass test:security-tooling. Require the cases that prove the cache
    # fails closed.
    beads_scan_tests = read_text(ROOT / "scripts/security/run-beads-gitleaks.test.mjs")
    for fragment in (
        'test("the scan runs the reader once on the commit and database that bd reports"',
        'test("an unchanged clean commit skips the reader and Gitleaks"',
        'test("a fake secret in a new record is found on the incremental path and never recorded"',
        'test("a fake secret only in the history of a changed record is found"',
        'test("a fake secret in a Dolt commit message is found"',
        'test("a reader failure refuses a partial scan and records nothing"',
        'test("a missing reader, or one built from other source, is refused"',
        'test("a Beads database that is not embedded Dolt is refused"',
        'test("a scan that would read a branch other than main is refused"',
        'test("every bd database call is read-only"',
        'echo "fake bd: a database command without --readonly: $*" >&2',
        'echo "fake reader: DOLT_METRICS_DISABLED is not set" >&2',
        'test("only repeated identical lines are dropped: a line that differs is still scanned"',
        'test("a changed Gitleaks config forces a full rescan"',
        'test("a changed scanner script or reader binary forces a full rescan"',
        "test(`a corrupt record (${label}) forces a full rescan`",
        'test("--full ignores the recorded state, even a stale one"',
        'test("beads:push pushes the commit that the scan checked, on a full scan and on a recorded clean state"',
        'test("a Beads write between the scan and the push makes beads:push refuse"',
        'test("a Beads write as the push starts is scanned right after the push"',
        'test("beads:push pushes nothing when the Beads scan finds a fake secret"',
        'echo "fake bd: bd was called from PATH, not through bd_read: $*" >&2',
        "test(`a secret at a Gitleaks chunk boundary is found (${label})`",
        'test("a secret in a line longer than one Gitleaks chunk is found"',
        'test("a JSON-escaped fake key block is found after an earlier BEGIN mention, current or history-only"',
        'test("the test\'s git setup and scanner runs ignore an inherited GIT_DIR"',
        '.filter(([name]) => !name.startsWith("GIT_"))',
    ):
        if fragment not in beads_scan_tests:
            raise SecurityToolingFailure(
                f"Beads scan cache tests lost a required case: {fragment}"
            )

    reader_tests = read_text(ROOT / "scripts/security/beads-reader.test.mjs")
    for fragment in (
        'test("the reader reads values that only the Dolt history keeps, and the scan finds a secret there"',
        'test("the reader reads an older commit as it was"',
        'test("the reader fails, and prints no pass, on a commit, folder, or database that it cannot read"',
        'test("the reader refuses to run without DOLT_METRICS_DISABLED"',
        'assert.deepEqual(snapshot(), before, "the reader wrote nothing under .beads");',
    ):
        if fragment not in reader_tests:
            raise SecurityToolingFailure(
                f"Beads reader tests lost a required case: {fragment}"
            )

    # beads:push pushes only while Dolt HEAD is the commit that the Beads scan
    # checked, and scans again when HEAD moved during the push.
    safe_push = read_text(ROOT / "scripts/beads/push-safe.sh")
    for fragment in (
        "scripts/security/run-gitleaks.sh",
        'bash "$ROOT_DIR/scripts/security/run-beads-gitleaks.sh" | tee "$scan_log"',
        'scanned_head="$(tail -n 1 "$scan_log" | sed -n',
        'if [[ "$current_head" != "$scanned_head" ]]; then',
        '"$ROOT_DIR/.cache/beads-bin/bd" -C "$ROOT_DIR" dolt push "$@"',
        'if [[ "$head_after_push" != "$scanned_head" ]]; then',
        'if ! bash "$ROOT_DIR/scripts/security/run-beads-gitleaks.sh"; then',
        # The pushed Dolt history keeps a published value, so the message
        # after a finding names rotation as the remedy (nxhx-s8y.1.125).
        BEADS_REMEDY,
        'See \\"What the Beads scan covers\\" in SECURITY.md.',
    ):
        if fragment not in safe_push:
            raise SecurityToolingFailure(
                f"Beads publication lost required preflight: {fragment}"
            )
    security_policy = read_text(ROOT / "SECURITY.md")
    beads_section = security_policy.partition("### What the Beads scan covers")[2]
    if " ".join(beads_section.split()).count(BEADS_REMEDY) < 2:
        raise SecurityToolingFailure(
            "SECURITY.md must name rotation as the remedy for a published Beads "
            "secret after the post-push scan and after the limits of the scan"
        )

    installer = read_text(ROOT / "scripts/hooks/install.sh")
    for fragment in (
        "core.hooksPath .beads/hooks",
        f'readonly GITLEAKS_VERSION="{EXPECTED_GITLEAKS_VERSION}"',
        "scripts/ci/check_security_tooling.py",
    ):
        if fragment not in installer:
            raise SecurityToolingFailure(f"hook installer lost required behavior: {fragment}")

    path_guard = read_text(ROOT / "scripts/lint/local_path_guard_staged.sh")
    for fragment in (
        "git diff --cached",
        "ABSOLUTE_LOCAL_PATTERN",
        "mac_home=",
        "linux_home=",
        "windows_home=",
    ):
        if fragment not in path_guard:
            raise SecurityToolingFailure(f"local-path guard lost required behavior: {fragment}")


def tracked_paths() -> list[str]:
    result = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        timeout=30,
    )
    return [path for path in result.stdout.decode("utf-8").split("\0") if path]


CAF_JSON_FILES = ("caf/workspace.cml.json", "caf/template-base.json")
CLAUDE_GUIDANCE = ".claude/CLAUDE.md"
CAF_GENERATED_GUIDANCE_HEADER = "<!-- GENERATED Claude Code project guidance"


def validate_caf_workspace_files() -> None:
    """Check the Caf workspace files that this repository commits.

    `caf compile run` rebuilds `build/caf/` in a fresh clone from the two
    committed Caf files, so each must hold one JSON object. `.claude/CLAUDE.md`
    must stay tracked and hand-written: when the file is missing,
    `caf guidance claude-code` writes generated rules that contradict
    AGENTS.md, and it leaves alone a file that lacks its generated header
    (owner decision nxhx-kvg). The lane write check skips `.claude/`, so this
    check is the one that reports a change to that file.
    """
    for relative in CAF_JSON_FILES:
        read_json(ROOT / relative)
    if CLAUDE_GUIDANCE not in tracked_paths():
        raise SecurityToolingFailure(
            f"{CLAUDE_GUIDANCE} must be tracked, so that Caf does not generate guidance that contradicts AGENTS.md"
        )
    if read_text(ROOT / CLAUDE_GUIDANCE).lstrip().startswith(CAF_GENERATED_GUIDANCE_HEADER):
        raise SecurityToolingFailure(
            f"{CLAUDE_GUIDANCE} must be hand-written: it starts with the header of Caf-generated guidance"
        )


def validate_ignores_and_tracked_files() -> int:
    ignored = {
        line.strip()
        for line in read_text(ROOT / ".gitignore").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    }
    missing = sorted(REQUIRED_IGNORES - ignored)
    if missing:
        raise SecurityToolingFailure(
            "credential/build ignore baseline is incomplete: " + ", ".join(missing)
        )

    sensitive_patterns = (
        ".env",
        ".env.*",
        ".npmrc",
        ".pypirc",
        ".netrc",
        "credentials.json",
        "credentials.*.json",
        "service-account*.json",
        "id_rsa",
        "id_rsa.*",
        "id_ed25519",
        "id_ed25519.*",
        "*.pem",
        "*.key",
        "*.p12",
        "*.pfx",
        "*.jks",
        "*.keystore",
        "*.kdbx",
        "*.ovpn",
    )
    paths = tracked_paths()
    sensitive_tracked = []
    for path in paths:
        if path == ".env.example" or path.endswith("/.env.example"):
            continue
        name = Path(path).name
        if any(fnmatch.fnmatchcase(name, pattern) for pattern in sensitive_patterns):
            sensitive_tracked.append(path)
    if sensitive_tracked:
        raise SecurityToolingFailure(
            "credential-shaped files are tracked: " + ", ".join(sensitive_tracked)
        )

    # Assemble prefixes so this checker does not contain a path that its own
    # staged guard would reject.
    local_patterns = (
        re.compile(r"/" + r"Users/[^\s\"'<>()[\]{}]+"),
        re.compile(r"/" + r"home/[^\s\"'<>()[\]{}]+"),
        re.compile(r"/" + r"(?:private/)?var/folders/[^\s\"'<>()[\]{}]+"),
        re.compile(r"[A-Za-z]:\\U" + r"sers\\[^\s\"'<>()[\]{}]+"),
        re.compile(r"/" + r"mnt/[A-Za-z]/Users/[^\s\"'<>()[\]{}]+"),
    )
    path_leaks = []
    scanned = 0
    for relative in paths:
        path = ROOT / relative
        try:
            if path.stat().st_size > 5_000_000:
                continue
            content = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        scanned += 1
        for line_number, line in enumerate(content.splitlines(), start=1):
            if any(pattern.search(line) for pattern in local_patterns):
                path_leaks.append(f"{relative}:{line_number}")
    if path_leaks:
        raise SecurityToolingFailure(
            "machine-local absolute paths are tracked: " + ", ".join(path_leaks)
        )
    return scanned


def validate_package_contract() -> None:
    package = read_json(PACKAGE)
    if package.get("license") != EXPECTED_LICENSE:
        raise SecurityToolingFailure(
            f"package.json must retain the {EXPECTED_LICENSE} license declaration"
        )
    license_digest = hashlib.sha256(LICENSE.read_bytes()).hexdigest()
    if license_digest != EXPECTED_LICENSE_SHA256:
        raise SecurityToolingFailure("LICENSE must remain the reviewed MIT license text")
    if package.get("engines") != {"node": ">=20.9.0"}:
        raise SecurityToolingFailure("package.json must retain the Next.js Node floor")

    scripts = package.get("scripts")
    if not isinstance(scripts, dict):
        raise SecurityToolingFailure("package.json scripts must be an object")
    # PINNED_SCRIPTS says why each script is pinned.
    for name, command in PINNED_SCRIPTS:
        if scripts.get(name) != command:
            raise SecurityToolingFailure(f"package.json lost {name}: {command}")

    # Versions move with Dependabot; removing a reviewed override is a
    # deliberate change that must also edit this list.
    overrides = package.get("overrides")
    missing = sorted(
        set(EXPECTED_OVERRIDES)
        - (set(overrides) if isinstance(overrides, dict) else set())
    )
    if missing:
        raise SecurityToolingFailure(
            "package.json lost reviewed dependency overrides: " + ", ".join(missing)
        )

    haxerc = read_json(HAXERC)
    if haxerc != {"version": EXPECTED_HAXE_VERSION, "resolveLibs": "scoped"}:
        raise SecurityToolingFailure("the Haxe toolchain contract drifted")


def validate_haxe_locks() -> None:
    genes = read_text(GENES_LOCK)
    genes_fragments = (
        (
            'lix --silent download "gh://github.com/fullofcaffeine/genes-ts#'
            f'{EXPECTED_GENES_COMMIT}"'
        ),
        f"genes-ts/{EXPECTED_GENES_VERSION}/github/{EXPECTED_GENES_COMMIT}",
        f"-D genes-ts={EXPECTED_GENES_VERSION}",
        "-lib helder.set",
        "--macro genes.Generator.use()",
        "--macro genes.react.InlineMarkup.enable()",
    )
    for fragment in genes_fragments:
        if fragment not in genes:
            raise SecurityToolingFailure(
                f"genes-ts Lix lock lost reviewed content: {fragment}"
            )
    if re.search(r"(?m)^-cp (?!\$\{HAXE_LIBCACHE\}/)", genes):
        raise SecurityToolingFailure("genes-ts Lix lock contains a non-cache classpath")

    helder = read_text(HELDER_LOCK)
    helder_fragments = (
        f'lix --silent download "haxelib:/helder.set#{EXPECTED_HELDER_VERSION}"',
        f"helder.set/{EXPECTED_HELDER_VERSION}/haxelib/src",
        f"-D helder.set={EXPECTED_HELDER_VERSION}",
    )
    for fragment in helder_fragments:
        if fragment not in helder:
            raise SecurityToolingFailure(
                f"helder.set Lix lock lost reviewed content: {fragment}"
            )
    if re.search(r"(?m)^-cp (?!\$\{HAXE_LIBCACHE\}/)", helder):
        raise SecurityToolingFailure("helder.set Lix lock contains a non-cache classpath")


def dependabot_npm_directories(source: str) -> set[str]:
    """The directories of the npm entries, in the layout dependabot.yml uses:
    two-space list items, four-space keys, and six-space directory items."""
    directories: set[str] = set()
    for entry in re.split(r"(?m)^  - (?=package-ecosystem:)", source)[1:]:
        if not entry.startswith("package-ecosystem: npm\n"):
            continue
        directories.update(re.findall(r"(?m)^    directory: (\S+)$", entry))
        listed = re.search(r"(?m)^    directories:\n((?:      - \S+\n)+)", entry)
        if listed is not None:
            directories.update(re.findall(r"- (\S+)", listed.group(1)))
    return directories


def validate_dependency_audit() -> int:
    """security:audit and security:audit:full audit every tracked lockfile
    with the reviewed policy, and Dependabot watches each lockfile folder.
    npm settings cannot narrow the audit: the command line forces online mode,
    the pinned registry, peer dependencies, and the dependency types, and in a
    workspace root it names the root and every workspace from the lockfile;
    npm gets no npm_config_* variables; an empty report passes only when a
    whole line of npm's log shows the registry answering; and a run fails when
    npm's logged advisory request leaves out a locked package in scope."""
    audit = read_text(ROOT / "scripts/security/audit-lockfiles.mjs")
    for fragment in (
        'spawnSync("git", ["ls-files", "-z"]',
        'const NPM_LOCKFILE = "package-lock.json";',
        'const REGISTRY = "https://registry.npmjs.org/";',
        '    "--package-lock-only",\n    ...policy.flags,\n    "--no-offline",\n'
        '    `--registry=${REGISTRY}`,\n    "--no-legacy-peer-deps",\n    "--loglevel=silly",\n'
        '    "--color=false",\n    "--json",\n    ...workspaceFlags,\n    "--prefix",\n',
        '["--workspaces", ...workspaces.map((name) => `--workspace=${name}`), "--include-workspace-root"]',
        'ci: {\n    flags: ["--omit=dev", "--include=optional", "--include=peer", '
        '"--audit-level=high"],\n    lowest: "high",',
        'full: {\n    flags: ["--include=dev", "--include=optional", "--include=peer", '
        '"--audit-level=moderate"],\n    lowest: "moderate",',
        'spawnSync("npm", npmAuditArgs(directory, policy, workspaces), {',
        "env: npmEnvironment(process.env),",
        "!/^npm_config_/i.test(name)",
        '  `^npm http fetch POST 200 ${REGISTRY.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}` +\n'
        '    "-/npm/v1/security/(?:advisories/bulk|audits/quick) \\\\d+ms$",\n'
        '  "m",\n',
        "auditsAnything && !REGISTRY_ANSWER.test(log)",
        'const REQUEST_START = "npm silly audit bulk request ";',
        'const REQUEST_END = "npm silly audit }";',
        "const missing = [...expected].filter((name) => !sent.has(name)).sort();",
        "const problems = auditProblems(run, policy, packages.size > 0);\n"
        "  if (problems.length === 0) {\n"
        '    problems.push(...requestProblems(run.stderr ?? "", packages, fileLinks));\n',
        "  if (declared !== locked) {\n",
        "const workspaces = workspaceNames(lock, manifest);",
        "runAudit(folder, policy, packagesInScope(lock, policy), workspaces.names, fileLinks)",
        "workspaces.names.length === 0 ? [] : fileLinkedDependencies(lock)",
        'const policy = args[0] === "--full" ? POLICIES.full : POLICIES.ci;',
        'readJson("support_matrix.json").toolchain.genesTooling',
        "archiveDigestProblems(await downloadArchive(record), record)",
    ):
        if fragment not in audit:
            raise SecurityToolingFailure(
                f"lockfile audit lost required behavior: {fragment}"
            )

    audit_tests = read_text(ROOT / "scripts/security/audit-lockfiles.test.mjs")
    for fragment in (
        'test("every tracked package-lock.json is selected, and another lockfile is refused"',
        'test("no tracked lockfile is a failure, not an empty pass"',
        'test("an empty lockfile that locks none of the declared dependencies is refused"',
        'test("a package from outside the registry is unaudited, but links and workspace folders are not"',
        'test("only the exact reviewed archive may skip npm audit"',
        'test("archive bytes must match both the recorded SHA-256 and the npm integrity"',
        'test("in this repository, every tracked lockfile is complete and only the reviewed archive skips npm audit"',
        'test("npm audit always runs online against the pinned registry, with its request log on"',
        'test("--full includes every dependency type, and the CI policy still omits development dependencies"',
        'test("npm_config_ variables in the environment do not reach npm"',
        'test("a recorded vulnerable lockfile fails at the policy threshold"',
        'test("a recorded advisory below the policy threshold passes"',
        'test("a recorded clean run passes because its log shows the registry answered"',
        'test("an empty report from an offline run cannot pass"',
        'test("an empty report passes without a request only when the lockfile has nothing to audit"',
        'test("the registry answer must be a whole line of npm\'s request log"',
        'test("the packages in scope are the name@version pairs that npm must ask about"',
        'test("npm\'s request body is read from its silly log, short or long"',
        'test("a package left out of npm\'s request fails the audit, whatever the reason"',
        'test("a workspace root names the root and every workspace on the command line"',
        'test("a workspace root\'s workspaces are the links into the root in its lockfile"',
        'test("a lockfile whose workspaces differ from package.json is refused"',
        'test("a workspace setting in an .npmrc cannot narrow the audit of a workspace root"',
        'test("legacy-peer-deps in an .npmrc cannot drop a peer dependency from the audit"',
        'test("a file: dependency in a workspace root fails the request check, and the message names it as the probable cause"',
        'test("an npm error or unparsable output fails, with npm\'s message"',
        'test("the archive download retries once after a pause, then gives up"',
    ):
        if fragment not in audit_tests:
            raise SecurityToolingFailure(
                f"lockfile audit tests lost a required case: {fragment}"
            )

    lockfile_directories = {
        "/" if parent == "." else f"/{parent}"
        for parent in (
            Path(path).parent.as_posix()
            for path in tracked_paths()
            if Path(path).name == "package-lock.json"
        )
    }
    watched = dependabot_npm_directories(read_text(DEPENDABOT))
    unwatched = sorted(lockfile_directories - watched)
    if unwatched:
        raise SecurityToolingFailure(
            "Dependabot has no npm entry for these lockfile folders: " + ", ".join(unwatched)
        )
    return len(lockfile_directories)


def main() -> int:
    try:
        version, digest = validate_installer()
        validate_beads_installer()
        validate_beads_toolchain_pin()
        action_count = validate_workflows()
        download_count = validate_download_retries()
        validate_gitleaks_config()
        validate_hook_wiring()
        validate_haxe_format_scope()
        validate_secret_scan_wiring()
        scanned_files = validate_ignores_and_tracked_files()
        validate_caf_workspace_files()
        validate_package_contract()
        validate_haxe_locks()
        lockfile_count = validate_dependency_audit()
        print(
            "security-tooling: OK: "
            f"Gitleaks {version} ({digest}), {action_count} commit-pinned Action uses, "
            f"{download_count} Haxe toolchain downloads with retries, "
            f"{scanned_files} tracked text files checked for path leaks, "
            f"formatter {EXPECTED_FORMATTER_VERSION}, Git/Dolt/decoded-Beads gates, "
            "the repository Beads client pin, credential ignores, "
            "the license, Node floor, release preflight and audit wiring, "
            f"the audit policy and Dependabot entries for {lockfile_count} lockfile folders, "
            "dependency overrides, and executable hook scripts"
        )
        return 0
    except (
        OSError,
        UnicodeError,
        subprocess.CalledProcessError,
        subprocess.TimeoutExpired,
        SecurityToolingFailure,
    ) as error:
        print(f"security-tooling: ERROR: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

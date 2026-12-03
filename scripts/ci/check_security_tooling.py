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
PACKAGE_LOCK = ROOT / "package-lock.json"
LICENSE = ROOT / "LICENSE"
README = ROOT / "README.md"
DOCS_ROOT = ROOT / "docs"
DOCS_INDEX = DOCS_ROOT / "README.md"
CLI_PACKAGE = ROOT / "tools/cli/package.json"
CLI_TSCONFIG = ROOT / "tools/cli/tsconfig.json"
CLI_RUNTIME_TSCONFIG = ROOT / "tools/cli/tsconfig.runtime.json"
TEST_LANES = ROOT / "config/test-lanes.json"
TEST_LANES_SCHEMA = ROOT / "schemas/test-lanes.schema.json"
CONFIG_SCHEMA = ROOT / "schemas/nextjshx-config.schema.json"
OUTPUT_MANIFEST_SCHEMA = ROOT / "schemas/generated-output-manifest.schema.json"
OUTPUT_TRANSACTION_SCHEMA = ROOT / "schemas/generated-output-transaction.schema.json"
NEXT_ENTRYPOINTS_SCHEMA = ROOT / "schemas/next-public-entrypoints.schema.json"
NEXT_SURFACE_SCHEMA = ROOT / "schemas/next-public-surface.schema.json"
NEXT_SURFACE_FIXTURES_SCHEMA = ROOT / "schemas/next-surface-fixtures.schema.json"
NEXT_BINDING_OVERRIDES_SCHEMA = ROOT / "schemas/next-binding-overrides.schema.json"
NEXT_BINDING_IMPLEMENTATIONS_SCHEMA = (
    ROOT / "schemas/next-binding-implementations.schema.json"
)
NEXT_BINDING_IR_SCHEMA = ROOT / "schemas/next-binding-ir.schema.json"
NEXT_DRIFT_SCHEMA = ROOT / "schemas/next-surface-drift.schema.json"
NEXT_ENTRYPOINTS = ROOT / "config/next-public-entrypoints.json"
NEXT_SURFACE = ROOT / "surface/next-public-surface.json"
NEXT_SURFACE_FIXTURES = ROOT / "tests/next-surface/fixtures.json"
NEXT_BINDING_OVERRIDES = ROOT / "config/next-binding-overrides.json"
NEXT_BINDING_IMPLEMENTATIONS = ROOT / "config/next-binding-implementations.json"
NEXT_BINDING_IR = ROOT / "surface/next-binding-ir.json"
NEXT_DRIFT = ROOT / "surface/next-surface-drift.json"
NEXT_OVERRIDE_SNAPSHOT = ROOT / "tests/snapshots/next-binding-overrides-v1.json"
SERVER_RUNTIME_EXTERN = ROOT / "src/nextjs/raw/ServerRuntime.hx"
HAXERC = ROOT / ".haxerc"
GENES_LOCK = ROOT / "haxe_libraries/genes-ts.hxml"
HELDER_LOCK = ROOT / "haxe_libraries/helder.set.hxml"
HAXE_FIXTURES = ROOT / "tests/haxe/fixtures.json"
HAXE_FIXTURES_SCHEMA = ROOT / "schemas/haxe-fixtures.schema.json"
PACKAGE_SHAPE_ARTIFACT = ROOT / "tests/package-shape/npm-artifact/package.json"
PACKAGE_SHAPE_TSCONFIG = ROOT / "tests/package-shape/consumer/tsconfig.json"
COMPILER_GAPS_TS_TSCONFIG = ROOT / "tests/compiler-gaps/tsconfig.typescript.json"
COMPILER_GAPS_CLASSIC_TSCONFIG = ROOT / "tests/compiler-gaps/tsconfig.classic.json"
NEXT_FIXTURE_TSCONFIG = ROOT / "tests/fixtures/next-stable/tsconfig.json"
NEXT_FIXTURE_PACKAGE = ROOT / "tests/fixtures/next-stable/package.json"
NEXT_FIXTURE_CONFIG = ROOT / "tests/fixtures/next-stable/nextjshx.config.json"
NEXT_FIXTURE_HXML = ROOT / "tests/fixtures/next-stable/nextjshx.hxml"
TODO_APP_ROOT = ROOT / "examples/todoapp-next"
TODO_APP_PACKAGE = TODO_APP_ROOT / "package.json"
TODO_APP_CONFIG = TODO_APP_ROOT / "nextjshx.config.json"
TODO_APP_NEXT_CONFIG = TODO_APP_ROOT / "next.config.mjs"
TODO_APP_TSCONFIG = TODO_APP_ROOT / "tsconfig.json"
TODO_APP_SEED = TODO_APP_ROOT / "data/seed.tsv"
TODO_APP_README = TODO_APP_ROOT / "README.md"
TODO_FLAGSHIP_DOC = ROOT / "docs/todoapp-flagship.md"
SHOWCASE_UI_ROOT = ROOT / "examples/showcase-ui"
SHOWCASE_UI_PACKAGE = SHOWCASE_UI_ROOT / "package.json"
SHOWCASE_UI_TSCONFIG = SHOWCASE_UI_ROOT / "tsconfig.json"
SHOWCASE_APP_ROOTS = (
    ROOT / "examples/showcase-landing",
    ROOT / "examples/showcase-blog",
    ROOT / "examples/showcase-commerce",
)
MIXED_ADOPTION_ROOT = ROOT / "examples/mixed-adoption"
MIXED_ADOPTION_TSCONFIG = MIXED_ADOPTION_ROOT / "tsconfig.json"
SHOWCASE_DOC = ROOT / "docs/showcases.md"
SHOWCASE_UI_FIXTURE_TSCONFIG = ROOT / "tests/showcase-ui/tsconfig.json"
NEXT_CORE_NAVIGATION_TSCONFIG = ROOT / "tests/next-core-navigation/tsconfig.json"
NEXT_COMPONENTS_TSCONFIG = ROOT / "tests/next-components/tsconfig.json"
NEXT_SERVER_TSCONFIG = ROOT / "tests/next-server/tsconfig.json"
CODECS_TSCONFIG = ROOT / "tests/codecs/tsconfig.json"
METADATA_SEGMENT_TSCONFIG = ROOT / "tests/metadata-segment/tsconfig.json"
ROUTE_HREFS_TSCONFIG = ROOT / "tests/route-hrefs/tsconfig.json"
ENVIRONMENT_BOUNDARIES_TSCONFIG = (
    ROOT / "tests/environment-boundaries/next-app/tsconfig.json"
)
SERVER_FUNCTIONS_TSCONFIG = ROOT / "tests/server-functions/next-app/tsconfig.json"
CACHE_BOUNDARIES_TSCONFIG = ROOT / "tests/cache-boundaries/next-app/tsconfig.json"
EXPECTED_ACTIONS = {
    "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node": "820762786026740c76f36085b0efc47a31fe5020",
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
EXPECTED_FORMATTER_VERSION = "1.18.0"
EXPECTED_HAXE_VERSION = "4.3.7"
EXPECTED_LIX_VERSION = "17.0.2"
EXPECTED_NEXTJSHX_OUTPUT = {
    "manifest": ".nextjshx/manifest.json",
    "format": "project",
    "language": "typescript",
    "intent": "reviewable",
    "profileVersion": 1,
    "sourceMaps": "external",
    "sourcesContent": True,
    "declarations": "public",
    "jsxRuntime": "automatic",
}
EXPECTED_AJV_VERSION = "8.20.0"
EXPECTED_ESLINT_VERSION = "10.16.0"
EXPECTED_REACT_HOOKS_ESLINT_VERSION = "7.1.1"
EXPECTED_TYPESCRIPT_ESLINT_PARSER_VERSION = "8.74.0"
EXPECTED_NEXT_VERSION = "16.4.6"
EXPECTED_NEXT_UPSTREAM_VERSION = "16.3.0-canary.87"
EXPECTED_NUQS_VERSION = "2.9.1"
EXPECTED_DND_KIT_HELPERS_VERSION = "0.5.0"
EXPECTED_DND_KIT_REACT_VERSION = "0.5.0"
EXPECTED_RADIX_SLOT_VERSION = "1.3.3"
EXPECTED_RECHARTS_VERSION = "3.10.1"
EXPECTED_REDUX_TOOLKIT_VERSION = "2.10.1"
EXPECTED_REDUX_TOOLKIT_IMMER_VERSION = "10.2.0"
EXPECTED_RECHARTS_IMMER_VERSION = "11.1.18"
EXPECTED_PACKAGE_VERSION_PATTERN = (
    r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
EXPECTED_PLAYWRIGHT_VERSION = "1.62.1"
EXPECTED_REACT_VERSION = "19.2.8"
EXPECTED_TYPESCRIPT_VERSION = "6.0.2"
EXPECTED_TYPESCRIPT_SPEC = "npm:@typescript/typescript6@6.0.2"
EXPECTED_GENES_TOOLING_VERSION = "0.5.0"
EXPECTED_GENES_TOOLING_URL = (
    "https://github.com/fullofcaffeine/genes-ts/releases/download/"
    "tooling-v0.5.0/genes-ts-tooling-0.5.0.tgz"
)
EXPECTED_GENES_TOOLING_INTEGRITY = (
    "sha512-x3db9dMduNOyP4BEeqLlTmujsnDfUcjQjoZiH3LOwRgrIB1Ti8EINHhaVnQX9e6n"
    "ZFgnaIoG7P0fWhLAahlT+w=="
)
EXPECTED_POSTCSS_VERSION = "8.5.23"
EXPECTED_LIGHTNINGCSS_VERSION = "1.32.0"
EXPECTED_BRACE_EXPANSION_VERSION = "5.1.2"
EXPECTED_FAST_URI_VERSION = "3.1.9"
EXPECTED_NANOID_VERSION = "3.3.18"
EXPECTED_SHARP_VERSION = "0.35.5"
EXPECTED_NODE_TYPES_VERSION = "20.19.24"
EXPECTED_REACT_TYPES_VERSION = "19.2.18"
EXPECTED_REACT_DOM_TYPES_VERSION = "19.2.4"
EXPECTED_GENES_VERSION = "1.50.0"
EXPECTED_GENES_COMMIT = "603ed8349775f86438a8b5be99cafa1a36544644"
EXPECTED_HELDER_VERSION = "0.3.1"
EXPECTED_LICENSE = "MIT"
EXPECTED_LICENSE_SHA256 = (
    "4b94a669679494329eee1795ae314c7d433f5fa341194c4c6a9ab30906ec0f99"
)
EXPECTED_WORKSPACES = [
    "tools/cli",
    "examples/showcase-ui",
    "examples/showcase-landing",
    "examples/showcase-blog",
    "examples/showcase-commerce",
    "examples/showcase-field-atlas",
    "examples/mixed-adoption",
    "examples/todoapp-next",
]
EXPECTED_OVERRIDES = (
    "@reduxjs/toolkit",
    "@typescript/old",
    "brace-expansion",
    "fast-uri",
    "nanoid",
    "postcss",
    "sharp",
)
PUBLIC_PREFLIGHT_COMMAND = (
    "npm run format:haxe:check && npm run lint:whitespace && "
    "npm run security:gitleaks && npm run security:beads-history && "
    "npm run security:audit && npm test"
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
    ):
        if fragment not in source:
            raise SecurityToolingFailure(
                f"pinned Beads installer lost required behavior: {fragment}"
            )
    if source.index('actual_sha256=') > source.index('tar -xzf "$archive"'):
        raise SecurityToolingFailure(
            "Beads source bytes must be verified before extraction"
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
    required_fragments = (
        "permissions:\n  contents: read",
        "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        "  secret-scan:\n",
        "  test-plan:\n",
        "  haxe-format:\n",
        "  compatibility-contract:\n",
        "  next-stable-fixture:\n",
        "  next-stable-declaration-drift:\n",
        "  next-canary-declaration-drift:\n",
        "  baseline-test-harness:\n",
        "  showcase-matrix:\n",
        "  todoapp-production-e2e:\n",
        "  security-tooling:\n",
        "  governance-result:\n",
        'cron: "23 4 * * *"',
        "fetch-depth: 0",
        "bash scripts/ci/install-gitleaks.sh --install-dir",
        "bash scripts/security/run-gitleaks.sh",
        "npx --no-install lix download",
        f"npx --no-install haxelib install formatter {EXPECTED_FORMATTER_VERSION} --quiet",
        "npm run security:audit",
        "npm run test:support-matrix",
        "npm run test:fixture:next-stable",
        "test:fixture:next-stable:turbopack",
        "test:fixture:next-stable:webpack",
        "npm run test:fixture:next-stable:smoke",
        "npm run drift:next:stable",
        "npm run drift:next:upstream",
        f"next@{EXPECTED_NEXT_UPSTREAM_VERSION}",
        "NEXTJSHX_NEXT_PACKAGE_DIR",
        "Next canary declaration drift (non-blocking)",
        "continue-on-error: true",
        'cat "$report" >> "$GITHUB_STEP_SUMMARY"',
        "npm run test:harness",
        "npm run test:showcases",
        "npm run test:example:todoapp",
        "Build and test the production todo app with zero retries",
        'NEXT_TELEMETRY_DISABLED: "1"',
        "npm run test:architecture",
        "npm run test:security-tooling",
        "npm run test:loop:validate",
        "npm run test:loop:explain",
        "--output .nextjshx/testing/plan.json",
        "This plan does not skip any existing required job.",
        "Require every declared governance job to succeed",
    )
    for fragment in required_fragments:
        if fragment not in workflow:
            raise SecurityToolingFailure(
                "governance workflow lost required guard: " + fragment.strip()
            )

    dependabot = read_text(DEPENDABOT)
    for ecosystem in ("package-ecosystem: npm", "package-ecosystem: github-actions"):
        if ecosystem not in dependabot:
            raise SecurityToolingFailure(f"Dependabot lost {ecosystem}")
    return action_count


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
    pre_commit = read_text(ROOT / "scripts/hooks/pre-commit")
    for fragment in (
        'scripts/lint/hx_format_guard.sh" --tool-only',
        'scripts/testing/test-lanes.mjs" check-staged',
        'scripts/testing/test-lanes.mjs" changed --staged --hook',
        "scripts/lint/local_path_guard_staged.sh",
        'scripts/lint/whitespace_guard.sh" --staged',
        'scripts/security/run-gitleaks.sh" --staged',
        "Validating staged JSON contracts",
        'BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"',
    ):
        if fragment not in pre_commit:
            raise SecurityToolingFailure(f"pre-commit lost required behavior: {fragment}")

    pre_push = read_text(ROOT / "scripts/hooks/pre-push")
    for fragment in (
        'scripts/security/run-gitleaks.sh"',
        'scripts/security/run-beads-gitleaks.sh"',
        "scripts/ci/check_security_tooling.py",
        'npm --prefix "$ROOT_DIR" run test:prepush',
    ):
        if fragment not in pre_push:
            raise SecurityToolingFailure(f"pre-push lost required behavior: {fragment}")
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
        "export --all",
        'history "$issue_id" --json',
        "mktemp",
        "refusing a partial security scan",
        "upstream beads issue #4867",
        "PR #4912",
        "gitleaks stdin",
    ):
        if fragment not in beads_scan:
            raise SecurityToolingFailure(
                f"decoded Beads history scan lost required behavior: {fragment}"
            )

    safe_push = read_text(ROOT / "scripts/beads/push-safe.sh")
    for fragment in (
        "scripts/security/run-gitleaks.sh",
        "scripts/security/run-beads-gitleaks.sh",
        '"$ROOT_DIR/.cache/beads-bin/bd" -C "$ROOT_DIR" dolt push "$@"',
    ):
        if fragment not in safe_push:
            raise SecurityToolingFailure(
                f"Beads publication lost required preflight: {fragment}"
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

    # public:preflight is the release gate until the release workflow owns it.
    # Its audit and secret-scan steps must still reach the real tools.
    scripts = package.get("scripts")
    if not isinstance(scripts, dict):
        raise SecurityToolingFailure("package.json scripts must be an object")
    for name, command in (
        ("public:preflight", PUBLIC_PREFLIGHT_COMMAND),
        ("security:audit", "npm audit --audit-level=moderate"),
        ("security:gitleaks", "bash scripts/security/run-gitleaks.sh"),
        ("security:beads-history", "bash scripts/security/run-beads-gitleaks.sh"),
    ):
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


def main() -> int:
    try:
        version, digest = validate_installer()
        validate_beads_installer()
        validate_beads_toolchain_pin()
        action_count = validate_workflows()
        validate_gitleaks_config()
        validate_hook_wiring()
        validate_haxe_format_scope()
        scanned_files = validate_ignores_and_tracked_files()
        validate_package_contract()
        validate_haxe_locks()
        print(
            "security-tooling: OK: "
            f"Gitleaks {version} ({digest}), {action_count} commit-pinned Action uses, "
            f"{scanned_files} tracked text files checked for path leaks, "
            f"formatter {EXPECTED_FORMATTER_VERSION}, Git/Dolt/decoded-Beads gates, "
            "the repository Beads client pin, credential ignores, "
            "the license, Node floor, release preflight and audit wiring, "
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

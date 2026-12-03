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
        raise SecurityToolingFailure(
            "LICENSE must remain the reviewed MIT license text"
        )
    if "[MIT License](LICENSE)" not in read_text(README):
        raise SecurityToolingFailure("README must link the MIT license")
    scripts = package.get("scripts")
    if not isinstance(scripts, dict):
        raise SecurityToolingFailure("package.json scripts must be an object")
    expected_scripts = {
        "format:haxe": "bash scripts/lint/hx_format_guard.sh --write",
        "format:haxe:check": "bash scripts/lint/hx_format_guard.sh",
        "lint:whitespace": "bash scripts/lint/whitespace_guard.sh --tracked",
        "security:gitleaks": "bash scripts/security/run-gitleaks.sh",
        "security:gitleaks:staged": "bash scripts/security/run-gitleaks.sh --staged",
        "security:beads-history": "bash scripts/security/run-beads-gitleaks.sh",
        "beads:install-pinned": (
            "bash scripts/ci/install-beads.sh --install-dir .cache/beads-bin"
        ),
        "security:audit": "npm audit --audit-level=moderate",
        "hooks:install": "bash scripts/hooks/install.sh",
        "beads:push": "bash scripts/beads/push-safe.sh",
        "support:docs": "node scripts/compat/support-matrix.mjs docs --write",
        "support:discover": "node scripts/compat/support-matrix.mjs discover",
        "support:require-genes": (
            "node scripts/compat/support-matrix.mjs discover --require-genes"
        ),
        "support:require-upstream": (
            "node scripts/compat/support-matrix.mjs discover --require-upstream"
        ),
        "surface:next:check": "node scripts/bindings/next-surface.mjs check",
        "surface:next:update": "node scripts/bindings/next-surface.mjs update",
        "bindings:next:check": (
            "node scripts/bindings/sync-next-bindings.mjs check"
        ),
        "bindings:next:update": (
            "node scripts/bindings/sync-next-bindings.mjs update"
        ),
        "drift:next:stable": (
            "node scripts/bindings/next-compatibility.mjs stable"
        ),
        "drift:next:upstream": (
            "node scripts/bindings/next-compatibility.mjs upstream"
        ),
        "test:architecture": "python3 scripts/ci/check_architecture_docs.py",
        "test:support-matrix": "node scripts/compat/support-matrix.mjs check",
        "test:security-tooling": "python3 scripts/ci/check_security_tooling.py",
        "test:loop:validate": "node scripts/testing/test-lanes.mjs validate",
        "test:loop:self": (
            "node scripts/testing/test-lanes.mjs self-test && "
            "node --test scripts/testing/test-lanes.test.mjs"
        ),
        "test:cli-preparation": (
            "node --test scripts/testing/cli-build-preparation.test.mjs"
        ),
        "test:loop:explain": "node scripts/testing/test-lanes.mjs explain",
        "test:focused": "node scripts/testing/test-lanes.mjs focused",
        "test:changed": "node scripts/testing/test-lanes.mjs changed",
        "test:smoke": "node scripts/testing/test-lanes.mjs smoke",
        "test:haxe:positive": "node scripts/testing/haxe-fixtures.mjs positive",
        "test:haxe:negative": "node scripts/testing/haxe-fixtures.mjs negative",
        "test:haxe": "node scripts/testing/haxe-fixtures.mjs all",
        "test:adapter-plan": "node scripts/testing/adapter-plan.mjs",
        "test:routes": "node scripts/testing/route-patterns.mjs",
        "test:page-layouts": "node scripts/testing/page-layouts.mjs",
        "test:metadata-segment": "node scripts/testing/metadata-segment.mjs",
        "test:route-handlers": "node scripts/testing/route-handlers.mjs",
        "test:special-files": "node scripts/testing/special-files.mjs",
        "test:proxy": "node scripts/testing/proxy.mjs",
        "test:route-hrefs": "node scripts/testing/route-hrefs.mjs",
        "test:environment-boundaries": (
            "node scripts/testing/environment-boundaries.mjs"
        ),
        "test:clientification-boundaries": (
            "node scripts/testing/clientification-boundaries.mjs"
        ),
        "test:client-components": "node scripts/testing/client-components.mjs",
        "test:mdx-components": "node scripts/testing/mdx-components.mjs",
        "test:content-blocks": "node scripts/testing/content-blocks.mjs",
        "test:dev": "node scripts/testing/dev-loop.mjs",
        "test:server-functions": "node scripts/testing/server-functions.mjs",
        "test:cache-boundaries": "node scripts/testing/cache-boundaries.mjs",
        "test:config-discovery": (
            "npm run test:config --workspace @nextjshx/cli-internal"
        ),
        "test:ownership-preflight": (
            "npm run test:ownership --workspace @nextjshx/cli-internal"
        ),
        "test:publication": (
            "npm run test:publication --workspace @nextjshx/cli-internal"
        ),
        "test:cli": "npm run test:commands --workspace @nextjshx/cli-internal",
        "nextjshx": "npm run cli --workspace @nextjshx/cli-internal --",
        "test:tooling": "npm test --workspace @nextjshx/cli-internal",
        "test:snapshots": "node scripts/testing/snapshots.mjs verify",
        "test:snapshots:update": "node scripts/testing/snapshots.mjs update",
        "test:package-shape": "node scripts/testing/package-shape.mjs",
        "test:compiler-gaps": "node scripts/testing/compiler-gaps.mjs",
        "test:example:mixed-adoption:source": (
            "node scripts/examples/mixed-adoption.mjs source"
        ),
        "test:example:mixed-adoption": (
            "node scripts/examples/mixed-adoption.mjs verify"
        ),
        "example:todoapp:clean": "node scripts/examples/todoapp-next.mjs clean",
        "test:example:todoapp:source": (
            "node scripts/examples/todoapp-next.mjs source"
        ),
        "test:example:todoapp:build": (
            "node scripts/examples/todoapp-next.mjs verify"
        ),
        "test:example:todoapp:smoke": (
            "node scripts/examples/todoapp-next.mjs smoke"
        ),
        "test:example:todoapp:e2e": (
            "playwright test tests/e2e/todoapp-next.spec.mjs "
            "--config playwright.config.mjs"
        ),
        "test:example:todoapp": (
            "npm run test:example:todoapp:build && "
            "npm run test:example:todoapp:smoke && "
            "npm run test:example:todoapp:e2e"
        ),
        "example:showcases:clean": "node scripts/examples/showcases.mjs clean",
        "test:showcases:source": "node scripts/examples/showcases.mjs source",
        "test:showcases": "node scripts/examples/showcases.mjs verify",
        "test:next-surface": "node scripts/testing/next-surface.mjs",
        "test:next-bindings": "node scripts/testing/next-bindings.mjs",
        "test:next-drift": "node scripts/testing/next-drift.mjs",
        "test:next-core-navigation": (
            "node scripts/testing/next-core-navigation.mjs"
        ),
        "test:next-components": "node scripts/testing/next-components.mjs",
        "test:showcase-ui": "node scripts/testing/showcase-ui.mjs",
        "test:dnd-kit": "node scripts/testing/dnd-kit.mjs",
        "test:recharts": "node scripts/testing/recharts.mjs",
        "integrations:check": (
            "node scripts/integrations/package-integrations.mjs"
        ),
        "test:integrations": "node scripts/testing/package-integrations.mjs",
        "test:next-server": "node scripts/testing/next-server.mjs",
        "test:codecs": "node scripts/testing/codecs.mjs",
        "test:harness": "node scripts/testing/test-lanes.mjs harness",
        "test:prepush": (
            "npm run test:plan && npm run test:support-matrix && "
            "npm run test:architecture && npm run test:security-tooling && "
            "npm run test:haxe && npm run test:adapter-plan && "
            "npm run test:routes && npm run test:snapshots && "
            "npm run test:package-shape && npm run test:compiler-gaps"
        ),
        "fixture:next:compile": "haxe tests/fixtures/next-stable/build.hxml",
        "fixture:next:typegen": "next typegen tests/fixtures/next-stable",
        "fixture:next:typecheck": (
            "tsc6 --project tests/fixtures/next-stable/tsconfig.json --noEmit"
        ),
        "fixture:next:build": "next build tests/fixtures/next-stable",
        "fixture:next:clean": "node scripts/fixtures/next-stable.mjs clean",
        "test:fixture:next-stable": (
            "npm run test:fixture:next-stable:turbopack"
        ),
        "test:fixture:next-stable:turbopack": (
            "node scripts/fixtures/next-stable.mjs verify --turbopack"
        ),
        "test:fixture:next-stable:webpack": (
            "node scripts/fixtures/next-stable.mjs verify --webpack"
        ),
        "test:fixture:next-stable:smoke": (
            "node scripts/fixtures/next-stable.mjs smoke"
        ),
        "test:fixture:next-stable:primary": (
            "npm run test:fixture:next-stable:turbopack && "
            "npm run test:fixture:next-stable:smoke"
        ),
        "test:fixture:next-stable:matrix": (
            "npm run test:fixture:next-stable:turbopack && "
            "npm run test:fixture:next-stable:smoke && "
            "npm run test:fixture:next-stable:webpack && "
            "npm run test:fixture:next-stable:smoke"
        ),
        "test:showcase:landing": (
            "node scripts/examples/showcases.mjs verify landing"
        ),
        "test:showcase:blog": "node scripts/examples/showcases.mjs verify blog",
        "test:showcase:commerce": (
            "node scripts/examples/showcases.mjs verify commerce"
        ),
        "test:showcase:field-atlas": (
            "node scripts/examples/showcases.mjs verify field-atlas"
        ),
        "test:fixture": (
            "npm run test:fixture:next-stable && "
            "npm run test:fixture:next-stable:smoke"
        ),
        "test": (
            "npm run test:plan && npm run test:support-matrix && "
            "npm run test:architecture && npm run test:security-tooling && "
            "npm run test:harness && "
            "npm run test:example:mixed-adoption && npm run test:fixture && "
            "npm run test:example:todoapp && npm run test:showcases"
        ),
        "public:preflight": PUBLIC_PREFLIGHT_COMMAND,
    }
    for name, command in expected_scripts.items():
        if scripts.get(name) != command:
            raise SecurityToolingFailure(f"package.json lost {name}: {command}")
    if package.get("engines") != {"node": ">=20.9.0"}:
        raise SecurityToolingFailure("package.json must retain the Next.js Node floor")
    if package.get("workspaces") != EXPECTED_WORKSPACES:
        raise SecurityToolingFailure(
            "package.json must retain the reviewed CLI and showcase workspaces"
        )
    expected_dev_dependencies = {
        "@dnd-kit/helpers": EXPECTED_DND_KIT_HELPERS_VERSION,
        "@dnd-kit/react": EXPECTED_DND_KIT_REACT_VERSION,
        "@genes-ts/tooling": EXPECTED_GENES_TOOLING_URL,
        "@next/mdx": EXPECTED_NEXT_VERSION,
        "@playwright/test": EXPECTED_PLAYWRIGHT_VERSION,
        "@radix-ui/react-slot": EXPECTED_RADIX_SLOT_VERSION,
        "@types/node": EXPECTED_NODE_TYPES_VERSION,
        "@types/react": EXPECTED_REACT_TYPES_VERSION,
        "@types/react-dom": EXPECTED_REACT_DOM_TYPES_VERSION,
        "@typescript-eslint/parser": EXPECTED_TYPESCRIPT_ESLINT_PARSER_VERSION,
        "ajv": EXPECTED_AJV_VERSION,
        "eslint": EXPECTED_ESLINT_VERSION,
        "eslint-plugin-react-hooks": EXPECTED_REACT_HOOKS_ESLINT_VERSION,
        "lix": EXPECTED_LIX_VERSION,
        "lightningcss": EXPECTED_LIGHTNINGCSS_VERSION,
        "next": EXPECTED_NEXT_VERSION,
        "nuqs": EXPECTED_NUQS_VERSION,
        "playwright-core": EXPECTED_PLAYWRIGHT_VERSION,
        "react": EXPECTED_REACT_VERSION,
        "react-dom": EXPECTED_REACT_VERSION,
        "react-is": EXPECTED_REACT_VERSION,
        "recharts": EXPECTED_RECHARTS_VERSION,
        "typescript": EXPECTED_TYPESCRIPT_SPEC,
    }
    if package.get("devDependencies") != expected_dev_dependencies:
        raise SecurityToolingFailure(
            "package.json must pin the reviewed toolchain and fixture dependencies"
        )
    expected_overrides = {
        "@reduxjs/toolkit": EXPECTED_REDUX_TOOLKIT_VERSION,
        "@typescript/old": f"npm:typescript@{EXPECTED_TYPESCRIPT_VERSION}",
        "brace-expansion": EXPECTED_BRACE_EXPANSION_VERSION,
        "fast-uri": EXPECTED_FAST_URI_VERSION,
        "nanoid": EXPECTED_NANOID_VERSION,
        "postcss": EXPECTED_POSTCSS_VERSION,
        "sharp": EXPECTED_SHARP_VERSION,
    }
    if package.get("overrides") != expected_overrides:
        raise SecurityToolingFailure(
            "package.json must retain the reviewed dependency security overrides"
        )

    fixture_package = read_json(NEXT_FIXTURE_PACKAGE)
    if (
        fixture_package.get("private") is not True
        or fixture_package.get("packageManager") != "npm@10.8.2"
        or fixture_package.get("scripts") != {"build": "nextjshx build"}
        or fixture_package.get("dependencies")
        != {
            "next": EXPECTED_NEXT_VERSION,
            "react": EXPECTED_REACT_VERSION,
            "react-dom": EXPECTED_REACT_VERSION,
        }
        or fixture_package.get("devDependencies")
        != {"typescript": EXPECTED_TYPESCRIPT_VERSION}
    ):
        raise SecurityToolingFailure(
            "stable fixture lost its exact clean-consumer build contract"
        )

    fixture_config = read_json(NEXT_FIXTURE_CONFIG)
    fixture_haxe = fixture_config.get("haxe")
    if (
        fixture_config.get("schemaVersion") != 1
        or fixture_config.get("appRoot") != "app"
        or not isinstance(fixture_haxe, dict)
        or fixture_haxe.get("hxml") != "nextjshx.hxml"
        or fixture_haxe.get("generatedRoot") != "src-gen"
        or fixture_haxe.get("defines")
        != [
            "genes.ts",
            "genes.ts.no_extension",
            "genes.ts.jsx_import_source=react",
        ]
        or fixture_config.get("next")
        != {"package": "next", "typedRoutes": True}
        or fixture_config.get("output")
        != {"manifest": ".nextjshx/manifest.json", "format": "project"}
    ):
        raise SecurityToolingFailure(
            "stable fixture lost its closed NextJsHx production-build config"
        )
    fixture_hxml = read_text(NEXT_FIXTURE_HXML)
    for fragment in (
        "-cp ../../../src",
        "-js src-gen/index.tsx",
        "--macro next_stable.AdapterPlan.install()",
        "--macro include('route_handler_fixture')",
        "--macro include('request_proxy_fixture')",
        "--macro include('special_file_fixture')",
        "-dce full",
    ):
        if fragment not in fixture_hxml:
            raise SecurityToolingFailure(
                f"stable fixture Haxe build lost required input: {fragment}"
            )

    todo_package = read_json(TODO_APP_PACKAGE)
    if (
        todo_package.get("name") != "nextjshx-todoapp-example"
        or todo_package.get("private") is not True
        or todo_package.get("packageManager") != "npm@10.8.2"
        or todo_package.get("scripts")
        != {
            "styles": "tailwindcss -i styles/app.css -o public/styles.css --minify",
            "dev": "node ../../scripts/examples/dev-with-styles.mjs",
            "build": "npm run styles && nextjshx build",
            "start": "next start",
            "generate": "nextjshx generate",
            "typecheck": "nextjshx typecheck",
        }
        or "exports" in todo_package
        or todo_package.get("dependencies")
        != {
            "@dnd-kit/helpers": EXPECTED_DND_KIT_HELPERS_VERSION,
            "@dnd-kit/react": EXPECTED_DND_KIT_REACT_VERSION,
            "@nextjshx/showcase-ui": "0.0.0",
            "next": EXPECTED_NEXT_VERSION,
            "nuqs": EXPECTED_NUQS_VERSION,
            "react": EXPECTED_REACT_VERSION,
            "react-dom": EXPECTED_REACT_VERSION,
            "react-is": EXPECTED_REACT_VERSION,
            "recharts": EXPECTED_RECHARTS_VERSION,
        }
        or todo_package.get("devDependencies")
        != {
            "@tailwindcss/cli": "4.3.3",
            "tailwindcss": "4.3.3",
            "typescript": EXPECTED_TYPESCRIPT_VERSION,
        }
        or todo_package.get("overrides")
        != {"@reduxjs/toolkit": EXPECTED_REDUX_TOOLKIT_VERSION}
    ):
        raise SecurityToolingFailure(
            "todo app lost its private exact-package production contract"
        )

    todo_config = read_json(TODO_APP_CONFIG)
    todo_haxe = todo_config.get("haxe")
    if (
        todo_config.get("schemaVersion") != 2
        or todo_config.get("appRoot") != "app"
        or not isinstance(todo_haxe, dict)
        or todo_haxe.get("sourceRoots")
        != ["haxe", "../showcase-ui/haxe"]
        or todo_haxe.get("generatedRoot") != "src-gen"
        or "hxml" in todo_haxe
        or "defines" in todo_haxe
        or todo_config.get("next")
        != {
            "package": "next",
            "typedRoutes": True,
            "cacheComponents": True,
        }
        or todo_config.get("output") != EXPECTED_NEXTJSHX_OUTPUT
    ):
        raise SecurityToolingFailure(
            "todo app lost its closed NextJsHx production-build config"
        )
    if read_text(TODO_APP_NEXT_CONFIG) != (
        "/** @type {import('next').NextConfig} */\n"
        "const nextConfig = {\n"
        "  cacheComponents: true,\n"
        "  experimental: {\n"
        "    useTypeScriptCli: false,\n"
        "  },\n"
        "  typedRoutes: true,\n"
        "};\n\n"
        "export default nextConfig;\n"
    ):
        raise SecurityToolingFailure(
            "todo app lost its exact native Cache Components config"
        )
    for relative in (
        "nextjshx.hxml",
        "haxe/TodoAppMain.hx",
        "haxe/todoapp/AdapterPlan.hx",
    ):
        if (TODO_APP_ROOT / relative).exists():
            raise SecurityToolingFailure(
                f"todo app retains compiler-owned plumbing: {relative}"
            )

    seed_lines = read_text(TODO_APP_SEED).splitlines()
    if (
        not seed_lines
        or seed_lines[0] != "id\tcompleted\tpriority\ttitle\tnote"
        or len(seed_lines) != 4
        or [line.split("\t", 1)[0] for line in seed_lines[1:]]
        != [
            "shape-first-release",
            "prove-production-build",
            "write-adoption-guide",
        ]
        or any(len(line.split("\t")) != 5 for line in seed_lines[1:])
    ):
        raise SecurityToolingFailure(
            "todo app deterministic fixed-schema seed drifted"
        )

    showcase_ui_package = read_json(SHOWCASE_UI_PACKAGE)
    if (
        showcase_ui_package.get("name") != "@nextjshx/showcase-ui"
        or showcase_ui_package.get("version") != "0.0.0"
        or showcase_ui_package.get("private") is not True
        or showcase_ui_package.get("packageManager") != "npm@10.8.2"
        or showcase_ui_package.get("type") != "module"
        or showcase_ui_package.get("sideEffects") != ["./src/styles/theme.css"]
        or showcase_ui_package.get("scripts")
        != {"typecheck": "tsc6 --project tsconfig.json --noEmit"}
        or showcase_ui_package.get("exports")
        != {
            "./badge": "./src/components/ui/badge.tsx",
            "./button": "./src/components/ui/button.tsx",
            "./card": "./src/components/ui/card.tsx",
            "./command": "./src/components/ui/command.tsx",
            "./icons": "./src/icons.ts",
            "./input": "./src/components/ui/input.tsx",
            "./separator": "./src/components/ui/separator.tsx",
            "./sheet": "./src/components/ui/sheet.tsx",
            "./textarea": "./src/components/ui/textarea.tsx",
            "./theme.css": "./src/styles/theme.css",
        }
        or showcase_ui_package.get("dependencies")
        != {
            "@radix-ui/react-dialog": "1.1.19",
            "@radix-ui/react-separator": "1.1.15",
            "@radix-ui/react-slot": EXPECTED_RADIX_SLOT_VERSION,
            "class-variance-authority": "0.7.1",
            "clsx": "2.1.1",
            "cmdk": "1.1.1",
            "lucide-react": "1.25.0",
            "tailwind-merge": "3.6.0",
            "tw-animate-css": "1.4.0",
        }
        or showcase_ui_package.get("peerDependencies")
        != {
            "react": EXPECTED_REACT_VERSION,
            "react-dom": EXPECTED_REACT_VERSION,
        }
        or showcase_ui_package.get("devDependencies")
        != {
            "@types/react": EXPECTED_REACT_TYPES_VERSION,
            "@types/react-dom": EXPECTED_REACT_DOM_TYPES_VERSION,
            "typescript": EXPECTED_TYPESCRIPT_SPEC,
        }
    ):
        raise SecurityToolingFailure(
            "shared showcase UI lost its private exact-package source contract"
        )

    showcase_names = {
        "showcase-landing": "@nextjshx/showcase-landing",
        "showcase-blog": "@nextjshx/showcase-blog",
        "showcase-commerce": "@nextjshx/showcase-commerce",
    }
    showcase_exports = {
        "showcase-landing": None,
        "showcase-blog": None,
        "showcase-commerce": None,
    }
    for showcase_root in SHOWCASE_APP_ROOTS:
        showcase_package = read_json(showcase_root / "package.json")
        expected_exports = showcase_exports[showcase_root.name]
        if (
            showcase_package.get("name") != showcase_names[showcase_root.name]
            or showcase_package.get("version") != "0.0.0"
            or showcase_package.get("private") is not True
            or showcase_package.get("packageManager") != "npm@10.8.2"
            or showcase_package.get("scripts")
            != {
                "styles": (
                    "tailwindcss -i styles/app.css -o public/styles.css --minify"
                ),
                "dev": "node ../../scripts/examples/dev-with-styles.mjs",
                "build": "npm run styles && nextjshx build",
                "start": "next start",
                "generate": "nextjshx generate",
                "typecheck": "nextjshx typecheck",
            }
            or showcase_package.get("dependencies")
            != {
                "@nextjshx/showcase-ui": "0.0.0",
                "next": EXPECTED_NEXT_VERSION,
                "react": EXPECTED_REACT_VERSION,
                "react-dom": EXPECTED_REACT_VERSION,
            }
            or showcase_package.get("devDependencies")
            != {
                "@tailwindcss/cli": "4.3.3",
                "tailwindcss": "4.3.3",
                "typescript": EXPECTED_TYPESCRIPT_VERSION,
            }
            or (
                expected_exports is None
                and "exports" in showcase_package
            )
            or (
                expected_exports is not None
                and showcase_package.get("exports") != expected_exports
            )
        ):
            raise SecurityToolingFailure(
                f"{showcase_root.name} lost its private exact-package contract"
            )

        showcase_config = read_json(showcase_root / "nextjshx.config.json")
        showcase_haxe = showcase_config.get("haxe")
        if (
            showcase_config.get("schemaVersion") != 2
            or showcase_config.get("appRoot") != "app"
            or not isinstance(showcase_haxe, dict)
            or showcase_haxe.get("sourceRoots")
            != ["haxe", "../showcase-ui/haxe"]
            or showcase_haxe.get("generatedRoot") != "src-gen"
            or "hxml" in showcase_haxe
            or "defines" in showcase_haxe
            or showcase_config.get("next")
            != {"package": "next", "typedRoutes": True}
            or showcase_config.get("output") != EXPECTED_NEXTJSHX_OUTPUT
        ):
            raise SecurityToolingFailure(
                f"{showcase_root.name} lost its closed NextJsHx build config"
            )

        showcase_legacy_plumbing = {
            "showcase-blog": ("BlogMain.hx", "blog"),
            "showcase-commerce": ("CommerceMain.hx", "commerce"),
            "showcase-field-atlas": ("FieldAtlasMain.hx", "field_atlas"),
            "showcase-landing": ("LandingMain.hx", "landing"),
        }
        main_name, package_name = showcase_legacy_plumbing[showcase_root.name]
        for relative in (
            "nextjshx.hxml",
            f"haxe/{main_name}",
            f"haxe/{package_name}/AdapterPlan.hx",
        ):
            if (showcase_root / relative).exists():
                raise SecurityToolingFailure(
                    f"{showcase_root.name} retains compiler-owned plumbing: {relative}"
                )

    mixed_package = read_json(MIXED_ADOPTION_ROOT / "package.json")
    if (
        mixed_package.get("name") != "@nextjshx/mixed-adoption"
        or mixed_package.get("version") != "0.0.0"
        or mixed_package.get("private") is not True
        or mixed_package.get("packageManager") != "npm@10.8.2"
        or mixed_package.get("exports")
        != {
            "./native-component": "./native/signal-card.tsx",
            "./native-hook": "./native/use-signal.ts",
            "./native-module": "./native/signal-format.ts",
        }
        or mixed_package.get("scripts")
        != {
            "styles": (
                "tailwindcss -i styles/app.css -o public/styles.css --minify"
            ),
            "dev": "node ../../scripts/examples/dev-with-styles.mjs",
            "generate": "nextjshx generate",
            "typecheck": "nextjshx typecheck",
            "build": "npm run styles && nextjshx build",
            "start": "next start",
        }
        or mixed_package.get("dependencies")
        != {
            "@nextjshx/showcase-ui": "0.0.0",
            "next": EXPECTED_NEXT_VERSION,
            "react": EXPECTED_REACT_VERSION,
            "react-dom": EXPECTED_REACT_VERSION,
        }
        or mixed_package.get("devDependencies")
        != {
            "@tailwindcss/cli": "4.3.3",
            "tailwindcss": "4.3.3",
            "typescript": EXPECTED_TYPESCRIPT_VERSION,
        }
    ):
        raise SecurityToolingFailure(
            "mixed-adoption example lost its exact native/Haxe package contract"
        )
    mixed_config = read_json(MIXED_ADOPTION_ROOT / "nextjshx.config.json")
    mixed_haxe = mixed_config.get("haxe")
    if (
        mixed_config.get("schemaVersion") != 2
        or mixed_config.get("appRoot") != "app"
        or not isinstance(mixed_haxe, dict)
        or mixed_haxe.get("sourceRoots")
        != ["haxe", "../showcase-ui/haxe"]
        or mixed_haxe.get("generatedRoot") != "src-gen"
        or "hxml" in mixed_haxe
        or "defines" in mixed_haxe
        or mixed_config.get("next")
        != {"package": "next", "typedRoutes": True}
        or mixed_config.get("output") != EXPECTED_NEXTJSHX_OUTPUT
    ):
        raise SecurityToolingFailure(
            "mixed-adoption example lost its closed NextJsHx config"
        )
    for relative in (
        "nextjshx.hxml",
        "haxe/MixedAdoptionMain.hx",
        "haxe/mixed_adoption/AdapterPlan.hx",
    ):
        if (MIXED_ADOPTION_ROOT / relative).exists():
            raise SecurityToolingFailure(
                f"mixed-adoption retains compiler-owned plumbing: {relative}"
            )

    package_lock = read_json(PACKAGE_LOCK)
    packages = package_lock.get("packages")
    if not isinstance(packages, dict):
        raise SecurityToolingFailure("package-lock.json has no packages map")
    root_lock = packages.get("")
    if (
        not isinstance(root_lock, dict)
        or root_lock.get("license") != EXPECTED_LICENSE
        or root_lock.get("devDependencies") != expected_dev_dependencies
        or root_lock.get("workspaces") != EXPECTED_WORKSPACES
    ):
        raise SecurityToolingFailure("package-lock root drifted from reviewed pins")
    mixed_lock = packages.get("examples/mixed-adoption")
    mixed_link = packages.get("node_modules/@nextjshx/mixed-adoption")
    if (
        not isinstance(mixed_lock, dict)
        or mixed_lock.get("name") != "@nextjshx/mixed-adoption"
        or mixed_lock.get("version") != "0.0.0"
        or mixed_link
        != {"resolved": "examples/mixed-adoption", "link": True}
    ):
        raise SecurityToolingFailure(
            "package-lock lost the reviewed mixed-adoption workspace identity"
        )

    cli_package = read_json(CLI_PACKAGE)
    expected_cli_scripts = {
        "build": "npm run build:test",
        "build:runtime": "node scripts/ensure-build.mjs runtime",
        "build:test": "node scripts/ensure-build.mjs test",
        "cli": "npm run build:runtime && node .tmp/src/cli.js",
        "test:commands": (
            "npm run build:test && node --test "
            ".tmp/test/adapter-plan-renderer.test.js "
            ".tmp/test/boundary-plan.test.js "
            ".tmp/test/cli-entrypoint.test.js .tmp/test/commands.test.js "
            ".tmp/test/dev-generated-tree.test.js "
            ".tmp/test/dev-process.test.js "
            ".tmp/test/dev.test.js .tmp/test/init.test.js "
            ".tmp/test/next-client-artifacts.test.js "
            ".tmp/test/profile.test.js "
            ".tmp/test/watch-inputs.test.js"
        ),
        "test:config": (
            "npm run build:test && node --test .tmp/test/config-discovery.test.js"
        ),
        "test:ownership": (
            "npm run build:test && node --test .tmp/test/ownership-preflight.test.js"
        ),
        "test:publication": (
            "npm run build:test && node --test .tmp/test/publication.test.js"
        ),
        "test": "npm run build:test && node --test .tmp/test/*.test.js",
    }
    expected_cli_dependencies = {
        "ajv": EXPECTED_AJV_VERSION,
        "typescript": EXPECTED_TYPESCRIPT_SPEC,
    }
    if (
        cli_package.get("name") != "@nextjshx/cli-internal"
        or cli_package.get("private") is not True
        or cli_package.get("type") != "module"
        or cli_package.get("bin") != {"nextjshx": "./bin/nextjshx.js"}
        or cli_package.get("scripts") != expected_cli_scripts
        or cli_package.get("devDependencies") != expected_cli_dependencies
        or cli_package.get("engines") != {"node": ">=20.9.0"}
    ):
        raise SecurityToolingFailure("internal CLI workspace contract drifted")
    cli_lock = packages.get("tools/cli")
    if (
        not isinstance(cli_lock, dict)
        or cli_lock.get("name") != "@nextjshx/cli-internal"
        or cli_lock.get("bin") != {"nextjshx": "bin/nextjshx.js"}
        or cli_lock.get("devDependencies") != expected_cli_dependencies
    ):
        raise SecurityToolingFailure("package-lock lost the internal CLI workspace")
    cli_link = packages.get("node_modules/@nextjshx/cli-internal")
    if (
        not isinstance(cli_link, dict)
        or cli_link.get("resolved") != "tools/cli"
        or cli_link.get("link") is not True
    ):
        raise SecurityToolingFailure("package-lock lost the internal CLI workspace link")

    cli_tsconfig = read_json(CLI_TSCONFIG)
    cli_options = cli_tsconfig.get("compilerOptions")
    if not isinstance(cli_options, dict) or any(
        cli_options.get(option) is not True
        for option in (
            "exactOptionalPropertyTypes",
            "noEmitOnError",
            "noUncheckedIndexedAccess",
            "strict",
        )
    ):
        raise SecurityToolingFailure("CLI TypeScript must retain strict fail-closed checks")
    cli_runtime_tsconfig = read_json(CLI_RUNTIME_TSCONFIG)
    if (
        cli_runtime_tsconfig.get("extends") != "./tsconfig.json"
        or cli_runtime_tsconfig.get("include") != ["src/**/*.ts"]
        or cli_runtime_tsconfig.get("exclude") != ["test/**/*.ts"]
    ):
        raise SecurityToolingFailure(
            "runtime CLI build must inherit strict checks while excluding the test corpus"
        )
    cli_build_helper = read_text(ROOT / "tools/cli/scripts/ensure-build.mjs")
    for fragment in (
        "createHash",
        "package-lock.json",
        "tsconfig.runtime.json",
        "typescript/package.json",
        ".nextjshx-cli-build.json",
        "runtimeOutputFingerprint",
        "testOutputFingerprint",
        "renameSync",
    ):
        if fragment not in cli_build_helper:
            raise SecurityToolingFailure(
                f"prepared CLI build lost stale-output protection: {fragment}"
            )

    config_schema = read_json(CONFIG_SCHEMA)
    if (
        config_schema.get("$id")
        != "https://nextjshx.dev/schemas/config-v2.json"
        or config_schema.get("additionalProperties") is not False
        or config_schema.get("properties", {})
        .get("schemaVersion", {})
        .get("const")
        != 2
    ):
        raise SecurityToolingFailure("NextJsHx config schema-v2 contract drifted")
    output_manifest_schema = read_json(OUTPUT_MANIFEST_SCHEMA)
    if (
        output_manifest_schema.get("$id")
        != "https://nextjshx.dev/schemas/generated-output-manifest-v3.json"
        or output_manifest_schema.get("additionalProperties") is not False
        or output_manifest_schema.get("properties", {})
        .get("protocol", {})
        .get("const")
        != "nextjshx.generated-output"
        or output_manifest_schema.get("properties", {})
        .get("version", {})
        .get("const")
        != 3
    ):
        raise SecurityToolingFailure("generated-output manifest schema-v3 drifted")
    output_transaction_schema = read_json(OUTPUT_TRANSACTION_SCHEMA)
    if (
        output_transaction_schema.get("$id")
        != "https://nextjshx.dev/schemas/generated-output-transaction-v1.json"
        or output_transaction_schema.get("additionalProperties") is not False
        or output_transaction_schema.get("properties", {})
        .get("protocol", {})
        .get("const")
        != "nextjshx.generated-output-transaction"
        or output_transaction_schema.get("properties", {})
        .get("version", {})
        .get("const")
        != 1
    ):
        raise SecurityToolingFailure("generated-output transaction schema-v1 drifted")

    entrypoints_schema = read_json(NEXT_ENTRYPOINTS_SCHEMA)
    surface_schema = read_json(NEXT_SURFACE_SCHEMA)
    surface_fixtures_schema = read_json(NEXT_SURFACE_FIXTURES_SCHEMA)
    binding_overrides_schema = read_json(NEXT_BINDING_OVERRIDES_SCHEMA)
    binding_implementations_schema = read_json(NEXT_BINDING_IMPLEMENTATIONS_SCHEMA)
    binding_ir_schema = read_json(NEXT_BINDING_IR_SCHEMA)
    drift_schema = read_json(NEXT_DRIFT_SCHEMA)
    surface_entrypoint_schema = surface_schema.get("$defs", {}).get(
        "publicEntrypoint", {}
    )
    if (
        entrypoints_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-public-entrypoints-v1.json"
        or entrypoints_schema.get("additionalProperties") is not False
        or entrypoints_schema.get("properties", {})
        .get("schemaVersion", {})
        .get("const")
        != 1
    ):
        raise SecurityToolingFailure("Next public-entrypoint schema-v1 drifted")
    if (
        surface_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-public-surface-v1.json"
        or surface_schema.get("additionalProperties") is not False
        or surface_schema.get("properties", {}).get("protocol", {}).get("const")
        != "nextjshx.next-public-surface"
        or surface_schema.get("properties", {}).get("version", {}).get("const")
        != 1
        or surface_schema.get("$defs", {}).get("semver", {}).get("pattern")
        != EXPECTED_PACKAGE_VERSION_PATTERN
        or "entrypointDeclaration"
        in surface_entrypoint_schema.get("required", [])
        or surface_entrypoint_schema.get("properties", {})
        .get("exports", {})
        .get("minItems")
        is not None
        or surface_schema.get("properties", {})
        .get("internalSupportingDeclarations", {})
        .get("minItems")
        != 0
    ):
        raise SecurityToolingFailure("Next normalized-surface schema-v1 drifted")
    if (
        surface_fixtures_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-surface-fixtures-v1.json"
        or surface_fixtures_schema.get("additionalProperties") is not False
    ):
        raise SecurityToolingFailure("Next surface-fixture schema-v1 drifted")
    if (
        binding_overrides_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-binding-overrides-v1.json"
        or binding_overrides_schema.get("additionalProperties") is not False
        or binding_overrides_schema.get("properties", {})
        .get("safetyOverrides", {})
        .get("maxItems")
        != 8
    ):
        raise SecurityToolingFailure("Next binding-override schema-v1 drifted")
    if (
        binding_implementations_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-binding-implementations-v1.json"
        or binding_implementations_schema.get("additionalProperties") is not False
        or binding_implementations_schema.get("properties", {})
        .get("schemaVersion", {})
        .get("const")
        != 1
    ):
        raise SecurityToolingFailure(
            "Next binding-implementation schema-v1 drifted"
        )
    if (
        binding_ir_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-binding-ir-v1.json"
        or binding_ir_schema.get("additionalProperties") is not False
        or binding_ir_schema.get("properties", {}).get("protocol", {}).get("const")
        != "nextjshx.next-binding-ir"
        or binding_ir_schema.get("$defs", {}).get("semver", {}).get("pattern")
        != EXPECTED_PACKAGE_VERSION_PATTERN
    ):
        raise SecurityToolingFailure("Next binding-IR schema-v1 drifted")
    if (
        drift_schema.get("$id")
        != "https://nextjshx.dev/schemas/next-surface-drift-v1.json"
        or drift_schema.get("additionalProperties") is not False
        or drift_schema.get("properties", {}).get("protocol", {}).get("const")
        != "nextjshx.next-surface-drift"
        or drift_schema.get("$defs", {}).get("semver", {}).get("pattern")
        != EXPECTED_PACKAGE_VERSION_PATTERN
    ):
        raise SecurityToolingFailure("Next drift-report schema-v1 drifted")

    entrypoints = read_json(NEXT_ENTRYPOINTS)
    entrypoint_packages = entrypoints.get("packages")
    allowlisted = entrypoints.get("entrypoints")
    if (
        entrypoints.get("$schema")
        != "../schemas/next-public-entrypoints.schema.json"
        or entrypoints.get("schemaVersion") != 1
        or entrypoint_packages
        != {
            "next": {"name": "next", "version": EXPECTED_NEXT_VERSION},
            "typescript": {
                "importName": "typescript",
                "name": "@typescript/typescript6",
                "version": EXPECTED_TYPESCRIPT_VERSION,
            },
        }
        or not isinstance(allowlisted, list)
        or len(allowlisted) != 17
    ):
        raise SecurityToolingFailure("Next public-entrypoint allowlist baseline drifted")
    signature_hashes = [
        export.get("signatureHash")
        for entrypoint in allowlisted
        if isinstance(entrypoint, dict)
        for export in entrypoint.get("exports", [])
        if isinstance(export, dict)
    ]
    if len(signature_hashes) != 68 or any(
        not isinstance(value, str)
        or re.fullmatch(r"sha256:[0-9a-f]{64}", value) is None
        or value == "sha256:" + "0" * 64
        for value in signature_hashes
    ):
        raise SecurityToolingFailure("Next allowlist lost reviewed export signatures")

    surface = read_json(NEXT_SURFACE)
    internal_declarations = surface.get("internalSupportingDeclarations")
    if (
        surface.get("protocol") != "nextjshx.next-public-surface"
        or surface.get("version") != 1
        or surface.get("sources", {}).get("packages") != entrypoint_packages
        or not isinstance(surface.get("publicEntrypoints"), list)
        or len(surface["publicEntrypoints"]) != 17
        or not isinstance(internal_declarations, list)
        or len(internal_declarations) == 0
        or re.fullmatch(r"sha256:[0-9a-f]{64}", surface.get("surfaceHash", ""))
        is None
        or any(
            not isinstance(declaration, dict)
            or declaration.get("compatibilityPromise") is not False
            or declaration.get("runtimeImportAllowed") is not False
            or not str(declaration.get("path", "")).startswith("dist/")
            for declaration in internal_declarations
        )
    ):
        raise SecurityToolingFailure("normalized Next public surface baseline drifted")
    surface_fixtures = read_json(NEXT_SURFACE_FIXTURES)
    if (
        surface_fixtures.get("$schema")
        != "../../schemas/next-surface-fixtures.schema.json"
        or surface_fixtures.get("schemaVersion") != 1
        or not isinstance(surface_fixtures.get("fixtures"), list)
        or len(surface_fixtures["fixtures"]) != 10
    ):
        raise SecurityToolingFailure("Next surface fixture catalog drifted")

    binding_overrides = read_json(NEXT_BINDING_OVERRIDES)
    safety_overrides = binding_overrides.get("safetyOverrides")
    generators = binding_overrides.get("generators")
    if (
        binding_overrides.get("$schema")
        != "../schemas/next-binding-overrides.schema.json"
        or binding_overrides.get("schemaVersion") != 1
        or binding_overrides.get("reviewedSurfaceHash") != surface.get("surfaceHash")
        or not isinstance(safety_overrides, list)
        or len(safety_overrides) != 8
        or not isinstance(generators, list)
        or len(generators) != 1
        or generators[0].get("output") != "src/nextjs/raw/ServerRuntime.hx"
        or not isinstance(binding_overrides.get("acceptedTransitions"), list)
    ):
        raise SecurityToolingFailure("reviewed Next binding overrides drifted")
    override_snapshot = read_json(NEXT_OVERRIDE_SNAPSHOT)
    if override_snapshot != {
        "snapshotVersion": 1,
        "reviewedSurfaceHash": binding_overrides.get("reviewedSurfaceHash"),
        "safetyOverrides": safety_overrides,
        "generators": generators,
    }:
        raise SecurityToolingFailure("Next binding override snapshot drifted")

    binding_implementations = read_json(NEXT_BINDING_IMPLEMENTATIONS)
    implementation_groups = binding_implementations.get("implementations")
    if (
        binding_implementations.get("$schema")
        != "../schemas/next-binding-implementations.schema.json"
        or binding_implementations.get("schemaVersion") != 1
        or binding_implementations.get("reviewedSurfaceHash")
        != surface.get("surfaceHash")
        or not isinstance(implementation_groups, list)
        or len(implementation_groups) != 15
        or sum(
            len(group.get("symbols", []))
            for group in implementation_groups
            if isinstance(group, dict)
        )
        != 65
        or sum(
            len(group.get("outputs", []))
            for group in implementation_groups
            if isinstance(group, dict)
        )
        != 55
        or any(
            not isinstance(group, dict)
            or group.get("owningBead")
            not in {"nxhx-f34.3.3", "nxhx-f34.3.4", "nxhx-f34.3.5"}
            or group.get("fixture")
            != {
                "nxhx-f34.3.3": "tests/next-core-navigation",
                "nxhx-f34.3.4": "tests/next-components",
                "nxhx-f34.3.5": "tests/next-server",
            }.get(group.get("owningBead"))
            for group in implementation_groups
        )
    ):
        raise SecurityToolingFailure("reviewed Next binding implementations drifted")

    binding_ir = read_json(NEXT_BINDING_IR)
    binding_exports = binding_ir.get("exports")
    generated_externs = binding_ir.get("generatedExterns")
    curated_externs = binding_ir.get("curatedExterns")
    transition_cursor = binding_overrides.get("bootstrapReview", {}).get(
        "initialIrHash"
    )
    for transition in binding_overrides.get("acceptedTransitions", []):
        if (
            not isinstance(transition, dict)
            or transition.get("fromIrHash") != transition_cursor
        ):
            raise SecurityToolingFailure(
                "Next binding acceptedTransitions must form a contiguous review chain"
            )
        transition_cursor = transition.get("toIrHash")
    if (
        binding_ir.get("protocol") != "nextjshx.next-binding-ir"
        or binding_ir.get("version") != 1
        or binding_ir.get("packages") != entrypoint_packages
        or binding_ir.get("surfaceHash") != surface.get("surfaceHash")
        or binding_ir.get("sources", {}).get("implementations")
        != "config/next-binding-implementations.json"
        or transition_cursor != binding_ir.get("irHash")
        or not isinstance(binding_exports, list)
        or len(binding_exports) != 68
        or sum(
            len(item.get("declarations", []))
            for item in binding_exports
            if isinstance(item, dict)
        )
        != 78
        or not isinstance(generated_externs, list)
        or len(generated_externs) != 1
        or generated_externs[0].get("output")
        != "src/nextjs/raw/ServerRuntime.hx"
        or not isinstance(curated_externs, list)
        or len(curated_externs) != 15
        or sum(
            len(group.get("outputs", []))
            for group in curated_externs
            if isinstance(group, dict)
        )
        != 55
        or {
            status: sum(
                1
                for item in binding_exports
                if isinstance(item, dict)
                and item.get("generation", {}).get("status") == status
            )
            for status in ("pending", "curated", "generated")
        }
        != {"pending": 2, "curated": 65, "generated": 1}
        or re.fullmatch(r"sha256:[0-9a-f]{64}", binding_ir.get("irHash", ""))
        is None
    ):
        raise SecurityToolingFailure("normalized Next binding IR baseline drifted")
    implementation_by_id = {
        group.get("id"): group
        for group in implementation_groups
        if isinstance(group, dict)
    }
    for curated in curated_externs:
        if not isinstance(curated, dict):
            raise SecurityToolingFailure("Next curated extern group is not an object")
        configured = implementation_by_id.get(curated.get("id"))
        if configured is None or {
            "module": curated.get("module"),
            "exports": curated.get("exports"),
            "strategy": curated.get("strategy"),
            "owningBead": curated.get("owningBead"),
            "fixture": curated.get("fixture"),
        } != {
            "module": configured.get("module"),
            "exports": [
                symbol.get("export")
                for symbol in configured.get("symbols", [])
                if isinstance(symbol, dict)
            ],
            "strategy": configured.get("strategy"),
            "owningBead": configured.get("owningBead"),
            "fixture": configured.get("fixture"),
        }:
            raise SecurityToolingFailure(
                "Next curated extern group drifted from its implementation manifest"
            )
        curated_outputs = curated.get("outputs")
        if not isinstance(curated_outputs, list) or [
            output.get("path")
            for output in curated_outputs
            if isinstance(output, dict)
        ] != configured.get("outputs"):
            raise SecurityToolingFailure(
                "Next curated extern output list drifted from its implementation manifest"
            )
        for output in curated_outputs:
            if not isinstance(output, dict):
                raise SecurityToolingFailure("Next curated output is not an object")
            relative = output.get("path")
            if not isinstance(relative, str):
                raise SecurityToolingFailure("Next curated output path is invalid")
            output_path = (ROOT / relative).resolve()
            if ROOT not in output_path.parents or not output_path.is_file():
                raise SecurityToolingFailure(
                    f"Next curated output escapes the repository: {relative}"
                )
            actual = "sha256:" + hashlib.sha256(output_path.read_bytes()).hexdigest()
            if output.get("sha256") != actual:
                raise SecurityToolingFailure(
                    f"Next curated output digest drifted: {relative}"
                )
            source = read_text(output_path)
            code = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", "", source)
            if re.search(r'@:jsRequire\s*\(\s*["\']next/dist', code):
                raise SecurityToolingFailure(
                    f"Next curated output imports a private runtime path: {relative}"
                )
            if re.search(r"\bDynamic\b", code):
                raise SecurityToolingFailure(
                    f"Next curated output introduced unsafe Haxe Dynamic: {relative}"
                )
    drift = read_json(NEXT_DRIFT)
    counts = drift.get("counts")
    if (
        drift.get("protocol") != "nextjshx.next-surface-drift"
        or drift.get("version") != 1
        or drift.get("baseline", {}).get("irHash") != binding_ir.get("irHash")
        or drift.get("candidate", {}).get("irHash") != binding_ir.get("irHash")
        or counts
        != {
            "compatible": 0,
            "additive": 0,
            "behavioralReviewRequired": 0,
            "breaking": 0,
            "unsupportedConstruct": 0,
        }
        or drift.get("changes") != []
        or drift.get("decision", {}).get("status") != "clean"
    ):
        raise SecurityToolingFailure("checked Next binding drift report is not clean")
    server_runtime = read_text(SERVER_RUNTIME_EXTERN)
    for fragment in (
        "typedef ServerRuntime = Undefinable<ServerRuntimeValue>;",
        'final NodeJs = "nodejs";',
        'final ExperimentalEdge = "experimental-edge";',
        'final Edge = "edge";',
    ):
        if fragment not in server_runtime:
            raise SecurityToolingFailure(
                f"generated ServerRuntime extern lost reviewed content: {fragment}"
            )
    if (
        server_runtime.count("@:ts.type") != 2
        or '\\"nodejs\\" | \\"experimental-edge\\" | \\"edge\\" | undefined'
        not in server_runtime
    ):
        raise SecurityToolingFailure(
            "generated ServerRuntime must preserve exact Haxe and TypeScript unions"
        )

    expected_lock_versions = {
        "node_modules/@dnd-kit/helpers": EXPECTED_DND_KIT_HELPERS_VERSION,
        "node_modules/@dnd-kit/react": EXPECTED_DND_KIT_REACT_VERSION,
        "node_modules/@playwright/test": EXPECTED_PLAYWRIGHT_VERSION,
        "node_modules/@types/node": EXPECTED_NODE_TYPES_VERSION,
        "node_modules/@types/react": EXPECTED_REACT_TYPES_VERSION,
        "node_modules/@types/react-dom": EXPECTED_REACT_DOM_TYPES_VERSION,
        "node_modules/@typescript-eslint/parser": (
            EXPECTED_TYPESCRIPT_ESLINT_PARSER_VERSION
        ),
        "node_modules/ajv": EXPECTED_AJV_VERSION,
        "node_modules/brace-expansion": EXPECTED_BRACE_EXPANSION_VERSION,
        "node_modules/eslint": EXPECTED_ESLINT_VERSION,
        "node_modules/eslint-plugin-react-hooks": (
            EXPECTED_REACT_HOOKS_ESLINT_VERSION
        ),
        "node_modules/lix": EXPECTED_LIX_VERSION,
        "node_modules/lightningcss": EXPECTED_LIGHTNINGCSS_VERSION,
        "node_modules/fast-uri": EXPECTED_FAST_URI_VERSION,
        "node_modules/nanoid": EXPECTED_NANOID_VERSION,
        "node_modules/next": EXPECTED_NEXT_VERSION,
        "node_modules/nuqs": EXPECTED_NUQS_VERSION,
        "node_modules/playwright-core": EXPECTED_PLAYWRIGHT_VERSION,
        "node_modules/playwright": EXPECTED_PLAYWRIGHT_VERSION,
        "node_modules/postcss": EXPECTED_POSTCSS_VERSION,
        "node_modules/sharp": EXPECTED_SHARP_VERSION,
        "node_modules/react": EXPECTED_REACT_VERSION,
        "node_modules/react-dom": EXPECTED_REACT_VERSION,
        "node_modules/react-is": EXPECTED_REACT_VERSION,
        "node_modules/recharts": EXPECTED_RECHARTS_VERSION,
        "node_modules/recharts/node_modules/@reduxjs/toolkit": (
            EXPECTED_REDUX_TOOLKIT_VERSION
        ),
        "node_modules/recharts/node_modules/@reduxjs/toolkit/node_modules/immer": (
            EXPECTED_REDUX_TOOLKIT_IMMER_VERSION
        ),
        "node_modules/recharts/node_modules/immer": EXPECTED_RECHARTS_IMMER_VERSION,
        "node_modules/typescript": EXPECTED_TYPESCRIPT_VERSION,
        "node_modules/typescript/node_modules/@typescript/old": (
            EXPECTED_TYPESCRIPT_VERSION
        ),
    }
    for path, version in expected_lock_versions.items():
        entry = packages.get(path)
        if not isinstance(entry, dict) or entry.get("version") != version:
            raise SecurityToolingFailure(
                f"package-lock did not resolve {path} to exact version {version}"
            )

    genes_tooling_lock = packages.get("node_modules/@genes-ts/tooling")
    if (
        not isinstance(genes_tooling_lock, dict)
        or genes_tooling_lock.get("version") != EXPECTED_GENES_TOOLING_VERSION
        or genes_tooling_lock.get("resolved") != EXPECTED_GENES_TOOLING_URL
        or genes_tooling_lock.get("integrity") != EXPECTED_GENES_TOOLING_INTEGRITY
    ):
        raise SecurityToolingFailure(
            "package-lock lost the exact Genes tooling archive identity"
        )

    typescript_lock = packages.get("node_modules/typescript")
    if (
        not isinstance(typescript_lock, dict)
        or typescript_lock.get("name") != "@typescript/typescript6"
    ):
        raise SecurityToolingFailure("package-lock lost the TypeScript 6 wrapper alias")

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
            "exact stable-fixture pins, "
            "dependency audit wiring, and executable hook scripts"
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

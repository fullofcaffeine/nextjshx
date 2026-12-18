import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import path from "node:path";

import {
  decodeClientReferenceManifest,
  MANIFEST_DECODING_LIMITS,
} from "./client-reference-manifest.js";

/** A client-reference manifest whose shape the decoder does not know. */
export const MANIFEST_SHAPE_CODE = "NXHX-BOUNDARY-MANIFEST-0006";
/** A client module that a manifest lists, but whose chunks cannot be measured. */
export const UNMEASURED_CHUNKS_CODE = "NXHX-BOUNDARY-CHUNKS-0007";

/**
 * The largest single page load of one client module. Each client-reference
 * manifest belongs to one page, and lists the static chunks that the browser
 * loads for the module on that page. Different pages can list the same code
 * in different chunk files, so the chunks of all pages are never added up.
 */
export interface NextClientArtifact {
  /** The static chunks of the largest page load, as `.next/...` paths. */
  readonly chunks: readonly string[];
  /** The total size of those chunks. */
  readonly bytes: number;
  /** Each manifest that lists exactly those chunks for the module. */
  readonly manifests: readonly string[];
}

export interface NextClientArtifactEvidence {
  readonly status: "available" | "unavailable";
  readonly reason: string;
  readonly artifacts: ReadonlyMap<string, NextClientArtifact>;
  /**
   * Modules that a manifest lists but whose chunks cannot be measured, with
   * the coded reason. A module is in `artifacts` or here, never in both.
   */
  readonly unmeasured: ReadonlyMap<string, string>;
}

export interface NextClientArtifactInspection {
  readonly freshnessInputs?: readonly string[];
  /** A report names no path outside this folder. The default is the project. */
  readonly workspaceRoot?: string;
}

type JsonObject = Record<string, unknown>;

const MANIFEST_SUFFIX = "_client-reference-manifest.js";
const STATIC_CHUNK_PREFIX = "/_next/static/";
const MODULE_EVALUATION_SUFFIX = " <module evaluation>";
// The same test as `path.split("/").some((segment) => segment === "..")`.
const PARENT_SEGMENT = /(?:^|\/)\.\.(?:\/|$)/;

function objectValue(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function containedRegularFile(root: string, relative: string): string | null {
  const segments = relative.split("/");
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return null;
  }
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index] as string);
    if (!existsSync(current)) {
      return null;
    }
    const status = lstatSync(current);
    if (
      status.isSymbolicLink() ||
      (index === segments.length - 1 ? !status.isFile() : !status.isDirectory())
    ) {
      return null;
    }
  }
  return current;
}

function walkManifestFiles(root: string): readonly string[] {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    return Object.freeze([]);
  }
  const files: string[] = [];
  const visit = (directory: string): void => {
    const entries = readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => Buffer.from(left.name).compare(Buffer.from(right.name)));
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        visit(candidate);
      } else if (entry.isFile() && entry.name.endsWith(MANIFEST_SUFFIX)) {
        files.push(candidate);
      }
    }
  };
  visit(root);
  return Object.freeze(files);
}

/**
 * The `clientModules` of a manifest, read as data by
 * decodeClientReferenceManifest, or why its shape is unsupported.
 */
function readManifestClientModules(
  file: string,
): { readonly clientModules: JsonObject } | { readonly unsupported: string } {
  // Checked before reading, so a huge file is never loaded. A UTF-8 file has
  // at least as many bytes as characters, so this is the decoder's bound or
  // stricter.
  const { maxSourceLength } = MANIFEST_DECODING_LIMITS;
  if (statSync(file).size > maxSourceLength) {
    return { unsupported: `the file is larger than ${maxSourceLength} bytes` };
  }
  const decoding = decodeClientReferenceManifest(readFileSync(file, "utf8"));
  if (decoding.status === "unsupported") {
    return { unsupported: decoding.detail };
  }
  const clientModules = objectValue(decoding.manifest.clientModules);
  return clientModules === null
    ? { unsupported: "the manifest has no clientModules object" }
    : { clientModules };
}

/** A static JavaScript chunk URL inside `/_next/static/`, as `static/...`. */
function staticChunk(url: unknown): string | null {
  if (
    typeof url !== "string" ||
    !url.startsWith(STATIC_CHUNK_PREFIX) ||
    !url.endsWith(".js") ||
    url.includes("\\") ||
    url.includes("\0") ||
    // A `..` path segment, found without splitting the path into an array.
    PARENT_SEGMENT.test(url)
  ) {
    return null;
  }
  return url.slice("/_next/".length);
}

/**
 * `[url, componentPaths, componentSizes]`: a merged chunk. Next writes this
 * form when `experimental.turbopackChunking.generateComponentChunks` is set
 * (`ClientChunk::Merged` in client_reference_manifest.rs). The browser loads
 * the file at `url`, which holds the code of every component chunk, or only
 * the components that it does not have yet. The URL is the whole chunk, the
 * one a first page load fetches, so it is the chunk measured; counting the
 * components as well would count the same code twice. Another page can list a
 * component's own chunk instead, which is why each page is measured alone.
 */
function mergedChunkUrl(chunk: readonly unknown[]): unknown {
  const [url, paths, sizes]: readonly unknown[] = chunk;
  return chunk.length === 3 &&
    isList(paths) &&
    isList(sizes) &&
    paths.length === sizes.length &&
    paths.every((component) => typeof component === "string") &&
    sizes.every((size) => typeof size === "number" && Number.isSafeInteger(size) && size >= 0)
    ? url
    : null;
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** The static chunks of one client module, or why they cannot be measured. */
function chunkValues(entry: unknown): { readonly chunks: readonly string[] } | { readonly unreadable: string } {
  const module = objectValue(entry);
  if (module === null || !isList(module.chunks)) {
    return { unreadable: "its entry has no chunk list" };
  }
  const chunks: string[] = [];
  for (const [index, chunk] of module.chunks.entries()) {
    const url = isList(chunk) ? mergedChunkUrl(chunk) : chunk;
    const relative = staticChunk(url);
    if (relative === null) {
      return {
        unreadable: `chunk ${index + 1} is neither a static JavaScript URL inside ${STATIC_CHUNK_PREFIX} nor a merged chunk [url, paths, sizes] with one`,
      };
    }
    chunks.push(relative);
  }
  return { chunks: Object.freeze(chunks) };
}

function moduleTarget(moduleKey: string, projectRoot: string): string | null {
  const canonical = moduleKey.endsWith(MODULE_EVALUATION_SUFFIX)
    ? moduleKey.slice(0, -MODULE_EVALUATION_SUFFIX.length)
    : moduleKey;
  const marker = "/[project]/";
  const normalizedRoot = projectRoot.split(path.sep).join("/");
  const rootName = path.posix.basename(normalizedRoot);
  const candidates = [
    `${marker}${rootName}/`,
    `${marker}${normalizedRoot}/`,
  ];
  for (const prefix of candidates) {
    const index = canonical.lastIndexOf(prefix);
    if (index >= 0) {
      return canonical.slice(index + prefix.length);
    }
  }
  const projectPrefix = "[project]/";
  if (canonical.startsWith(projectPrefix)) {
    const relative = canonical.slice(projectPrefix.length);
    const rootIndex = relative.lastIndexOf(`/${rootName}/`);
    return rootIndex >= 0
      ? relative.slice(rootIndex + rootName.length + 2)
      : relative;
  }
  return null;
}

// The age check stops here, so that a wrong input folder cannot make it run long.
const MAX_FRESHNESS_ENTRIES = 50_000;

/**
 * Names an input for the report. A path outside the workspace can hold private
 * folder names of this machine, so the report does not show it.
 */
function inputName(projectRoot: string, workspaceRoot: string, input: string): string {
  const inWorkspace = path.relative(workspaceRoot, input);
  if (path.isAbsolute(inWorkspace) || inWorkspace.split(path.sep)[0] === "..") {
    return "an input outside the workspace";
  }
  return `the input ${path.relative(projectRoot, input).split(path.sep).join("/")}`;
}

/**
 * Returns why the build cannot be trusted as newer than every input, or null.
 *
 * A symbolic link stops the check: its own age says nothing about the age of
 * the files behind it.
 */
function freshnessReason(
  projectRoot: string,
  buildId: string,
  inspection: NextClientArtifactInspection,
): string | null {
  const workspaceRoot = inspection.workspaceRoot ?? projectRoot;
  const builtAt = lstatSync(buildId).mtimeMs;
  let visited = 0;
  const visit = (candidate: string): string | null => {
    if (!existsSync(candidate)) {
      return null;
    }
    const status = lstatSync(candidate);
    if (status.isSymbolicLink()) {
      const name = inputName(projectRoot, workspaceRoot, candidate);
      return `NextJsHx cannot check whether the build is current, because ${name} is a symbolic link; replace the link with a real file or folder to get byte evidence.`;
    }
    visited += 1;
    if (visited > MAX_FRESHNESS_ENTRIES) {
      return `NextJsHx cannot check whether the build is current, because the inputs hold more than ${MAX_FRESHNESS_ENTRIES} files and folders.`;
    }
    if (status.mtimeMs > builtAt) {
      return "Project inputs changed after the completed Next build; run nextjshx build before using byte evidence.";
    }
    if (!status.isDirectory()) {
      return null;
    }
    for (const entry of readdirSync(candidate, { withFileTypes: true })) {
      if (
        entry.name === ".git" ||
        entry.name === ".next" ||
        entry.name === ".nextjshx" ||
        entry.name === "node_modules"
      ) {
        continue;
      }
      const reason = visit(path.join(candidate, entry.name));
      if (reason !== null) {
        return reason;
      }
    }
    return null;
  };
  for (const input of [...new Set(inspection.freshnessInputs ?? [])].sort()) {
    const reason = visit(input);
    if (reason !== null) {
      return reason;
    }
  }
  return null;
}

function completedBuildReason(
  projectRoot: string,
  nextVersion: string,
  inspection: NextClientArtifactInspection,
): string | null {
  const nextRoot = path.join(projectRoot, ".next");
  if (
    !existsSync(nextRoot) ||
    lstatSync(nextRoot).isSymbolicLink() ||
    !lstatSync(nextRoot).isDirectory()
  ) {
    return "No contained Next production build directory was found.";
  }
  const buildId = containedRegularFile(nextRoot, "BUILD_ID");
  const framework = containedRegularFile(nextRoot, "diagnostics/framework.json");
  if (buildId === null || readFileSync(buildId, "utf8").trim().length === 0) {
    return "No completed Next production build was found (.next/BUILD_ID is absent).";
  }
  if (framework === null) {
    return "The completed build has no inspectable Next framework identity.";
  }
  try {
    // This is an external Next build artifact and is immediately narrowed.
    const decoded: unknown = JSON.parse(readFileSync(framework, "utf8"));
    const identity = objectValue(decoded);
    if (identity?.name !== "Next.js" || identity.version !== nextVersion) {
      return `The completed build was not produced by the configured Next ${nextVersion}.`;
    }
  } catch {
    return "The completed build has a malformed Next framework identity.";
  }
  return freshnessReason(projectRoot, buildId, inspection);
}

/** The total size of the chunk files, or why one of them cannot be measured. */
function chunkBytes(nextRoot: string, chunks: readonly string[]): { readonly bytes: number } | { readonly unreadable: string } {
  let bytes = 0;
  for (const chunk of chunks) {
    const file = containedRegularFile(nextRoot, chunk);
    if (file === null) {
      return { unreadable: `its chunk .next/${chunk} is not a regular file inside .next` };
    }
    bytes += statSync(file).size;
  }
  return { bytes };
}

function unavailableEvidence(reason: string): NextClientArtifactEvidence {
  return Object.freeze({
    status: "unavailable" as const,
    reason,
    artifacts: new Map<string, NextClientArtifact>(),
    unmeasured: new Map<string, string>(),
  });
}

interface Observation {
  /** The static chunks that each manifest, one page, lists for the module. */
  readonly pages: Map<string, Set<string>>;
  /** The first reason why a chunk that a manifest lists cannot be read. */
  unreadable: string | null;
}

function byteOrder(left: string, right: string): number {
  return Buffer.from(left).compare(Buffer.from(right));
}

/**
 * The largest page load among the pages that list a module, or why one of
 * them cannot be measured. Every page is measured, because the one that
 * cannot be measured could be the largest. Pages are visited in byte order,
 * so a tie keeps the first chunk set.
 */
function largestPageLoad(
  nextRoot: string,
  pages: ReadonlyMap<string, ReadonlySet<string>>,
): NextClientArtifact | { readonly unreadable: string } {
  let largest: { chunks: readonly string[]; key: string; bytes: number; manifests: string[] } | null = null;
  for (const [manifest, pageChunks] of [...pages].sort(([left], [right]) => byteOrder(left, right))) {
    const chunks = [...pageChunks].sort(byteOrder);
    const measured = chunkBytes(nextRoot, chunks);
    if ("unreadable" in measured) {
      return measured;
    }
    // A chunk path never holds "\0" (see staticChunk), so this key is exact.
    const key = chunks.join("\0");
    if (largest === null || measured.bytes > largest.bytes) {
      largest = { chunks, key, bytes: measured.bytes, manifests: [manifest] };
    } else if (key === largest.key) {
      largest.manifests.push(manifest);
    }
  }
  if (largest === null) {
    // Not reached: the manifest that adds a module also adds its page.
    return { unreadable: "no manifest lists chunks for it" };
  }
  return Object.freeze({
    chunks: Object.freeze(largest.chunks.map((chunk) => `.next/${chunk}`)),
    bytes: largest.bytes,
    manifests: Object.freeze(largest.manifests),
  });
}

export function inspectNextClientArtifacts(
  projectRoot: string,
  nextVersion: string,
  options: NextClientArtifactInspection = {},
): NextClientArtifactEvidence {
  const unavailable = completedBuildReason(
    projectRoot,
    nextVersion,
    options,
  );
  if (unavailable !== null) {
    return unavailableEvidence(unavailable);
  }
  const nextRoot = path.join(projectRoot, ".next");
  const manifests = walkManifestFiles(path.join(nextRoot, "server/app"));
  if (manifests.length === 0) {
    return unavailableEvidence("The completed build exposes no App Router client-reference manifests.");
  }
  const observations = new Map<string, Observation>();
  for (const manifest of manifests) {
    const relativeManifest = path.relative(projectRoot, manifest).split(path.sep).join("/");
    const read = readManifestClientModules(manifest);
    if ("unsupported" in read) {
      // Fail closed: a manifest that cannot be read as data gives no evidence
      // at all, rather than a partial byte count from the other manifests.
      return unavailableEvidence(
        `${MANIFEST_SHAPE_CODE}: ${relativeManifest} is not a client-reference manifest shape that this NextJsHx release reads (${read.unsupported}). ` +
          "NextJsHx reads these files as data and never runs them. Build with the configured Next release and Turbopack, or update NextJsHx for the new shape.",
      );
    }
    for (const [moduleKey, value] of Object.entries(read.clientModules)) {
      const target = moduleTarget(moduleKey, projectRoot);
      if (target === null) {
        continue;
      }
      const observation = observations.get(target) ?? {
        pages: new Map<string, Set<string>>(),
        unreadable: null,
      };
      observations.set(target, observation);
      // One manifest can list a module twice, as itself and as its
      // `<module evaluation>`; both are part of the same page load.
      const page = observation.pages.get(relativeManifest) ?? new Set<string>();
      observation.pages.set(relativeManifest, page);
      const listed = chunkValues(value);
      if ("unreadable" in listed) {
        // Fail closed for this module only: the chunks that can be read
        // would give fewer bytes than the browser loads.
        observation.unreadable ??= `${relativeManifest} lists it, but ${listed.unreadable}`;
        continue;
      }
      for (const chunk of listed.chunks) {
        page.add(chunk);
      }
    }
  }
  const artifacts = new Map<string, NextClientArtifact>();
  const unmeasured = new Map<string, string>();
  for (const [target, observation] of [...observations].sort(([left], [right]) => byteOrder(left, right))) {
    const measured =
      observation.unreadable === null
        ? largestPageLoad(nextRoot, observation.pages)
        : { unreadable: observation.unreadable };
    if ("unreadable" in measured) {
      unmeasured.set(
        target,
        `${UNMEASURED_CHUNKS_CODE}: the compatible build lists this generated adapter as a client reference, but its chunks cannot be measured: ${measured.unreadable}. ` +
          "It gets no byte count rather than a partial one. Rebuild with the configured Next release, or update NextJsHx if Next writes a new chunk form.",
      );
      continue;
    }
    artifacts.set(target, measured);
  }
  return Object.freeze({
    status: "available" as const,
    reason:
      "Observed from a compatible completed Next production build; native and third-party transitive graph completeness remains Next-owned.",
    artifacts,
    unmeasured,
  });
}

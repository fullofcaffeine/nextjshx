import {
  existsSync,
  lstatSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";

import type { NextProjectDiscovery } from "./discovery.js";

interface HxmlInventory {
  readonly hxmlFiles: Set<string>;
  readonly classPaths: Set<string>;
  readonly resources: Set<string>;
  readonly libraries: Set<string>;
}

/** Files that choose the Haxe version, the libraries, or the packages. */
const TOOLCHAIN_FILE_NAMES = [
  ".haxerc",
  "bun.lock",
  "bun.lockb",
  "haxelib.json",
  "lix.scope",
  "package-lock.json",
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
] as const;

function bytewise(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
}

/** Removes one pair of quotes around the whole text. */
function unquoted(text: string): string {
  return /^(["']).*\1$/.test(text) ? text.slice(1, -1) : text;
}

/**
 * Splits an HXML file into arguments, by the rules of Haxe.
 *
 * A line is a comment, an option with the rest of the line as its one value, or
 * one name. A quote, a backslash or a `#` inside a line is plain text.
 */
function hxmlArguments(file: string): readonly string[] {
  return readFileSync(file, "utf8")
    .split(/[\r\n]+/)
    .flatMap((source) => {
      const line = unquoted(source.trim());
      if (line === "" || line.startsWith("#")) {
        return [];
      }
      const space = line.startsWith("-") ? line.indexOf(" ") : -1;
      return space === -1
        ? [line]
        : [line.slice(0, space), unquoted(line.slice(space + 1).trim())];
    });
}

/**
 * Replaces each `${NAME}` in a path. Gives null when a name is unknown.
 *
 * lix sets `SCOPE_DIR` to the folder of `.haxerc`, and a library inside the
 * repository uses it. The other names come from the environment.
 */
function expandedPath(value: string, scopeRoot: string | null): string | null {
  let missing = false;
  const expanded = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const replacement = name === "SCOPE_DIR" ? scopeRoot : process.env[name];
    if (replacement === undefined || replacement === null) {
      missing = true;
      return "";
    }
    return replacement;
  });
  return missing ? null : expanded;
}

function optionValue(
  args: readonly string[],
  index: number,
  names: readonly string[],
): { readonly value: string; readonly consumed: number } | null {
  const argument = args[index] as string;
  for (const name of names) {
    if (argument === name) {
      const value = args[index + 1];
      return value === undefined ? null : { value, consumed: 1 };
    }
    if (argument.startsWith(`${name}=`)) {
      return { value: argument.slice(name.length + 1), consumed: 0 };
    }
  }
  return null;
}

/**
 * Adds an HXML file, and what it names, to the inventory.
 *
 * Limit: Haxe resolves a class path against the last `-C` folder of the whole
 * build. Here `-C` counts only for the lines after it in the same file.
 */
function collectHxml(
  file: string,
  projectRoot: string,
  scopeRoot: string | null,
  inventory: HxmlInventory,
): void {
  const absolute = path.resolve(file);
  if (inventory.hxmlFiles.has(absolute)) {
    return;
  }
  inventory.hxmlFiles.add(absolute);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    return;
  }
  const args = hxmlArguments(absolute);
  let cwd = projectRoot;
  const resolvedInput = (value: string): string | null => {
    const expanded = expandedPath(value, scopeRoot);
    return expanded === null ? null : path.resolve(cwd, expanded);
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    const cwdOption = optionValue(args, index, ["--cwd", "-C"]);
    if (cwdOption !== null) {
      const resolved = resolvedInput(cwdOption.value);
      if (resolved !== null) {
        cwd = resolved;
      }
      index += cwdOption.consumed;
      continue;
    }
    const classPath = optionValue(args, index, ["-cp", "-p", "--class-path"]);
    if (classPath !== null) {
      const resolved = resolvedInput(classPath.value);
      if (resolved !== null) {
        inventory.classPaths.add(resolved);
      }
      index += classPath.consumed;
      continue;
    }
    const resource = optionValue(args, index, ["-resource", "-r", "--resource"]);
    if (resource !== null) {
      const separator = resource.value.lastIndexOf("@");
      const resourcePath = separator === -1
        ? resource.value
        : resource.value.slice(0, separator);
      const resolved = resolvedInput(resourcePath);
      if (resolved !== null) {
        inventory.resources.add(resolved);
      }
      index += resource.consumed;
      continue;
    }
    const library = optionValue(args, index, ["-lib", "-L", "--library"]);
    if (library !== null) {
      inventory.libraries.add(library.value.split(":", 1)[0] as string);
      index += library.consumed;
      continue;
    }
    if (!argument.startsWith("-") && argument.endsWith(".hxml")) {
      const nested = resolvedInput(argument);
      if (nested !== null) {
        collectHxml(nested, projectRoot, scopeRoot, inventory);
      }
    }
  }
}

/**
 * Finds the HXML file of a library in the scoped `haxe_libraries` folders.
 *
 * Haxe reads a library file that is a symbolic link, so this follows links too.
 */
function libraryHxml(
  library: string,
  discovery: NextProjectDiscovery,
): string | null {
  if (!/^[A-Za-z0-9_.-]+$/.test(library)) {
    return null;
  }
  for (const root of haxeInputRoots(discovery)) {
    const candidate = path.join(root, "haxe_libraries", `${library}.hxml`);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function nearestHaxeScopeRoot(start: string): string | null {
  let current = path.resolve(start);
  while (true) {
    if (existsSync(path.join(current, ".haxerc"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function haxeInputRoots(discovery: NextProjectDiscovery): readonly string[] {
  const scope = nearestHaxeScopeRoot(discovery.packageRoot);
  return Object.freeze(bytewise(new Set([
    discovery.packageRoot,
    discovery.workspaceRoot,
    ...(scope === null ? [] : [scope]),
  ])));
}

/**
 * Lists every file and folder that a Haxe build of this project reads.
 *
 * `nextjshx boundaries` compares their age with the age of the last Next build,
 * so that it does not report the sizes of an old build. A listed path can be
 * missing, for example a lockfile of another package manager.
 *
 * Run Haxe first. A missing HXML file gives no error here, because Haxe already
 * names a file that it cannot read.
 */
export function haxeInputPaths(discovery: NextProjectDiscovery): readonly string[] {
  if (discovery.config === null || discovery.configuredPaths === null || discovery.configPath === null) {
    throw new Error("Haxe input discovery requires a configured NextJsHx project");
  }
  const inventory: HxmlInventory = {
    hxmlFiles: new Set(),
    classPaths: new Set(),
    resources: new Set(),
    libraries: new Set(),
  };
  const scopeRoot = nearestHaxeScopeRoot(discovery.packageRoot);
  collectHxml(discovery.configuredPaths.hxml, discovery.packageRoot, scopeRoot, inventory);
  // A library file can name more libraries. The loop also visits those, because
  // a Set returns the values that are added while it is read.
  for (const library of inventory.libraries) {
    const libraryFile = libraryHxml(library, discovery);
    if (libraryFile !== null) {
      collectHxml(libraryFile, discovery.packageRoot, scopeRoot, inventory);
    }
  }

  const inputs = new Set([
    ...inventory.hxmlFiles,
    ...inventory.classPaths,
    ...inventory.resources,
    path.resolve(discovery.configPath),
  ]);
  for (const root of haxeInputRoots(discovery)) {
    for (const name of TOOLCHAIN_FILE_NAMES) {
      inputs.add(path.join(root, name));
    }
    const libraries = path.join(root, "haxe_libraries");
    if (existsSync(libraries) && lstatSync(libraries).isDirectory()) {
      inputs.add(libraries);
    }
  }
  for (const relative of discovery.config.haxe.extraInputs) {
    inputs.add(path.resolve(discovery.packageRoot, ...relative.split("/")));
  }
  return Object.freeze(bytewise(inputs));
}

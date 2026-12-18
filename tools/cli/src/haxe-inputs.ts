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

function tokenizeHxmlLine(line: string, file: string, lineNumber: number): readonly string[] {
  const tokens: string[] = [];
  let value = "";
  let quote: "\"" | "'" | null = null;
  let escaped = false;
  const push = (): void => {
    if (value.length > 0) {
      tokens.push(value);
      value = "";
    }
  };
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index] as string;
    if (escaped) {
      value += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) {
        quote = null;
      } else {
        value += character;
      }
      continue;
    }
    if (character === "\"" || character === "'") {
      quote = character;
      continue;
    }
    if (character === "#") {
      break;
    }
    if (/\s/.test(character)) {
      push();
      continue;
    }
    value += character;
  }
  if (escaped || quote !== null) {
    throw new Error(`${file}:${lineNumber}: unterminated escape or quote in HXML input`);
  }
  push();
  return Object.freeze(tokens);
}

function hxmlArguments(file: string): readonly string[] {
  return Object.freeze(
    readFileSync(file, "utf8")
      .replaceAll("\r\n", "\n")
      .split("\n")
      .flatMap((line, index) => tokenizeHxmlLine(line, file, index + 1)),
  );
}

function expandedPath(value: string): string | null {
  let missing = false;
  const expanded = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const replacement = process.env[name];
    if (replacement === undefined) {
      missing = true;
      return "";
    }
    return replacement;
  });
  return missing ? null : expanded;
}

function resolvedInput(cwd: string, value: string): string | null {
  const expanded = expandedPath(value);
  return expanded === null ? null : path.resolve(cwd, expanded);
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

function collectHxml(file: string, projectRoot: string, inventory: HxmlInventory): void {
  const absolute = path.resolve(file);
  if (inventory.hxmlFiles.has(absolute)) {
    return;
  }
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new Error(`HXML input is missing or not a regular file: ${absolute}`);
  }
  inventory.hxmlFiles.add(absolute);
  const args = hxmlArguments(absolute);
  let cwd = projectRoot;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    const cwdOption = optionValue(args, index, ["--cwd"]);
    if (cwdOption !== null) {
      const resolved = resolvedInput(cwd, cwdOption.value);
      if (resolved !== null) {
        cwd = resolved;
      }
      index += cwdOption.consumed;
      continue;
    }
    const classPath = optionValue(args, index, ["-cp", "--class-path"]);
    if (classPath !== null) {
      const resolved = resolvedInput(cwd, classPath.value);
      if (resolved !== null) {
        inventory.classPaths.add(resolved);
      }
      index += classPath.consumed;
      continue;
    }
    const resource = optionValue(args, index, ["-resource", "--resource"]);
    if (resource !== null) {
      const separator = resource.value.lastIndexOf("@");
      const resourcePath = separator === -1
        ? resource.value
        : resource.value.slice(0, separator);
      const resolved = resolvedInput(cwd, resourcePath);
      if (resolved !== null) {
        inventory.resources.add(resolved);
      }
      index += resource.consumed;
      continue;
    }
    const library = optionValue(args, index, ["-lib", "--library"]);
    if (library !== null) {
      inventory.libraries.add(library.value.split(":", 1)[0] as string);
      index += library.consumed;
      continue;
    }
    if (!argument.startsWith("-") && argument.endsWith(".hxml")) {
      const nested = resolvedInput(cwd, argument);
      if (nested !== null) {
        collectHxml(nested, projectRoot, inventory);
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
  collectHxml(discovery.configuredPaths.hxml, discovery.packageRoot, inventory);
  // A library file can name more libraries. The loop also visits those, because
  // a Set returns the values that are added while it is read.
  for (const library of inventory.libraries) {
    const libraryFile = libraryHxml(library, discovery);
    if (libraryFile !== null) {
      collectHxml(libraryFile, discovery.packageRoot, inventory);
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

#!/usr/bin/env node

// Writes the Haxe externs of React components from their TypeScript types.
//
// TypeScript first emits the declarations (.d.ts) of the components in memory.
// Its type checker then resolves the props of each component. No component or
// package code runs. A type that this script does not know stops the run, so a
// binding never becomes wider than the component without notice.
//
//   node scripts/bindings/ui-externs.mjs update   writes the files
//   node scripts/bindings/ui-externs.mjs check    compares them, for CI

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const CONFIG_PATH = path.join(ROOT, "examples/showcase-ui/ui-externs.json");
const ts = createRequire(import.meta.url)("typescript");

export class UiExternFailure extends Error {}

// React gives about 280 shared DOM props to each component. A binding holds
// these, when the component has them. The header of each file says so.
const COMMON_PROPS = [
  "className",
  "hidden",
  "id",
  "onBlur",
  "onClick",
  "onFocus",
  "onKeyDown",
  "role",
  "tabIndex",
  "title",
];
// React declares these for all elements, but they have a use only in a field.
const FIELD_PROPS = ["autoFocus", "defaultValue"];
const FIELD_OWNERS = new Set(["InputHTMLAttributes", "TextareaHTMLAttributes"]);
// TypeScript has one number type. These props take whole numbers.
const INT_PROPS = new Set(["cols", "maxLength", "minLength", "rows", "size", "tabIndex"]);
const EVENTS = new Set(["ChangeEvent", "FocusEvent", "KeyboardEvent", "MouseEvent", "SyntheticEvent"]);
const HAXE_KEYWORDS = new Set(
  (
    "abstract break case cast catch class continue default do dynamic else enum extends extern false final for " +
    "function if implements import in inline interface macro new null operator overload override package private " +
    "public return static super switch this throw true try typedef untyped using var while"
  ).split(" "),
);

const pascal = (text) =>
  text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");

/** A compiler host that parses each package file once, because two programs read the same ones. */
const parsedPackageFiles = new Map();
function compilerHost(options) {
  const host = ts.createCompilerHost(options);
  const { getSourceFile } = host;
  host.getSourceFile = (file, version, ...rest) => {
    if (!file.includes("/node_modules/")) return getSourceFile(file, version, ...rest);
    const key = JSON.stringify([file, version]);
    if (!parsedPackageFiles.has(key)) parsedPackageFiles.set(key, getSourceFile(file, version, ...rest));
    return parsedPackageFiles.get(key);
  };
  return host;
}

/** Emits the declarations in memory and returns a program that reads them. */
function declarationProgram(tsconfigPath, sources) {
  const directory = path.dirname(tsconfigPath);
  const parsed = ts.parseJsonConfigFileContent(
    ts.readConfigFile(tsconfigPath, ts.sys.readFile).config,
    ts.sys,
    directory,
  );
  const options = {
    ...parsed.options,
    composite: false,
    declaration: true,
    declarationMap: false,
    emitDeclarationOnly: true,
    incremental: false,
    noEmit: false,
    tsBuildInfoFile: undefined,
  };
  const emitted = new Map();
  const source = ts.createProgram(sources, options, compilerHost(options));
  const result = source.emit(
    undefined,
    (file, text) => emitted.set(path.resolve(file), text),
    undefined,
    true,
  );
  stopOnDiagnostics([...ts.getPreEmitDiagnostics(source), ...result.diagnostics]);

  const readOptions = { ...options, emitDeclarationOnly: false, noEmit: true };
  const host = compilerHost(readOptions);
  const { fileExists, getSourceFile, readFile } = host;
  host.fileExists = (file) => emitted.has(path.resolve(file)) || fileExists(file);
  host.readFile = (file) => emitted.get(path.resolve(file)) ?? readFile(file);
  host.getSourceFile = (file, version, ...rest) => {
    const text = emitted.get(path.resolve(file));
    return text === undefined
      ? getSourceFile(file, version, ...rest)
      : ts.createSourceFile(file, text, version, true);
  };
  const roots = sources.map((file) => file.replace(/\.tsx?$/, ".d.ts"));
  const program = ts.createProgram(roots, readOptions, host);
  stopOnDiagnostics(ts.getPreEmitDiagnostics(program));
  return { program, roots };
}

function stopOnDiagnostics(diagnostics) {
  if (diagnostics.length === 0) return;
  const text = diagnostics
    .slice(0, 5)
    .map((item) => {
      const file = item.file === undefined ? "" : `${path.basename(item.file.fileName)}: `;
      return `${file}${ts.flattenDiagnosticMessageText(item.messageText, " ")}`;
    })
    .join("\n");
  throw new UiExternFailure(`TypeScript reports ${diagnostics.length} error(s):\n${text}`);
}

/** Reads the props of each exported component of one module. */
function readComponents({ config, module, program, file, use }) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const components = [];
  for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
    const stop = (reason) => {
      throw new UiExternFailure(
        `${module}: ${symbol.name}: ${reason}. Change the component, or name it under \`omit\` in ui-externs.json with a reason.`,
      );
    };
    const target = (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
    // JSX reads a lowercase name as an HTML tag, so only the others are components.
    const isTag = /^[a-z]/.test(symbol.name) && symbol.name !== "default";
    if (isTag || (target.flags & ts.SymbolFlags.Value) === 0) continue;
    if (config.omit[symbol.name] !== undefined) {
      use(`omit ${symbol.name}`);
      continue;
    }
    if (symbol.name === "default") stop("this script binds only named exports");
    const signatures = checker.getTypeOfSymbolAtLocation(symbol, source).getCallSignatures();
    if (signatures.length !== 1) stop("it is not a function component with one signature");
    const [parameter] = signatures[0].parameters;
    const type = parameter && checker.getTypeOfSymbolAtLocation(parameter, source);
    if (type?.isUnion()) stop("its props are a union of types");
    components.push({
      name: symbol.name,
      props: (type?.getProperties() ?? []).map((prop) => ({
        name: prop.name,
        optional: (prop.flags & ts.SymbolFlags.Optional) !== 0,
        ...originOf(prop, source),
        type: checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(prop, source)),
      })),
    });
  }
  return { checker, components };
}

const isReact = (node) => node.getSourceFile().fileName.includes("/@types/react/");

/**
 * Tells who declares a prop: the component ("own", with the module or a
 * package as the source), one HTML element, or all of React's DOM. A component
 * can declare a name that React has too, so each declaration counts.
 */
function originOf(prop, source) {
  const declarations = prop.declarations ?? [];
  if (declarations.some((node) => node.getSourceFile() === source)) return { origin: "own", inModule: true };
  if (declarations.length === 0 || !declarations.every(isReact)) return { origin: "own", inModule: false };
  const owners = declarations.map((node) => (ts.isInterfaceDeclaration(node.parent) ? node.parent.name.text : ""));
  const owner = owners.find((name) => /.HTMLAttributes$/.test(name) && name !== "AllHTMLAttributes");
  return owner === undefined ? { origin: "shared" } : { origin: "element", owner };
}

/** Generates the text of one Haxe module. `use` marks an entry of the config as needed. */
function generateModule({ checker, components, config, module, use }) {
  const imports = new Set();
  const names = new Map();
  const enums = new Map();
  const typedefs = new Map();
  const externs = [];
  const prefix = config.prefix[module] ?? "";
  const importPath = `${config.importPath}/${module}`;

  function fail(component, prop, reason) {
    throw new UiExternFailure(
      `${module}: ${component}.${prop.name} has the type \`${checker.typeToString(prop.type, undefined, ts.TypeFormatFlags.NoTruncation)}\`: ${reason}. ` +
        "Make the type simpler in the component, or name the prop under `omit` in ui-externs.json with a reason.",
    );
  }

  /** Two different things must not get one name. `owner` says what the name is for. */
  function claim(name, owner) {
    if ((names.get(name) ?? owner) !== owner) {
      throw new UiExternFailure(`${module}: ${owner} and ${names.get(name)} both give the Haxe name ${name}`);
    }
    names.set(name, owner);
  }

  function enumOf(component, prop, values) {
    const name = component + pascal(prop.name);
    claim(name, `the values of ${component}.${prop.name}`);
    const lines = [...values].sort().map((value) => {
      const field = pascal(value);
      if (!/^[A-Z]/.test(field)) fail(component, prop, `"${value}" gives no Haxe name`);
      return `\tfinal ${field} = ${JSON.stringify(value)};`;
    });
    if (new Set(lines.map((line) => line.split(" ")[1])).size !== lines.length) {
      fail(component, prop, "two values give the same Haxe name");
    }
    enums.set(name, `enum abstract ${name}(String) to String {\n${lines.join("\n")}\n}`);
    return name;
  }

  /**
   * The type of a callback parameter. The component gives this value to Haxe,
   * so the type must be exact: a narrower type would hide some values.
   */
  function parameterType(component, prop, type) {
    const event = type.symbol?.name;
    if (EVENTS.has(event) && type.symbol.declarations.some(isReact)) {
      const element = checker.getTypeArguments(type)[0]?.symbol?.name ?? "";
      if (!/^HTML\w*Element$/.test(element)) fail(component, prop, "the event has no HTML element");
      imports.add(`genes.react.${event}`);
      return `${event}<js.html.${element.replace(/^HTML/, "")}>`;
    }
    if ((type.flags & ts.TypeFlags.Boolean) !== 0) return "Bool";
    if ((type.flags & ts.TypeFlags.String) !== 0) return "String";
    if ((type.flags & ts.TypeFlags.Number) !== 0) return "Float";
    return fail(component, prop, "this script does not know the type of a callback parameter");
  }

  function haxeType(component, prop, type) {
    const parts = type.isUnion() ? type.types : [type];
    if (isReactNode(prop)) {
      imports.add("nextjs.raw.react.ReactNode");
      return "ReactNode";
    }
    if ((type.flags & ts.TypeFlags.Boolean) !== 0) return "Bool";
    // A prop that takes any text, and maybe more, takes a String. That is
    // narrower than the component, so it is safe.
    if (parts.some((part) => (part.flags & ts.TypeFlags.String) !== 0 || isOpenString(part))) {
      return "String";
    }
    if (parts.some((part) => (part.flags & ts.TypeFlags.BooleanLike) !== 0)) {
      fail(component, prop, "it takes some boolean values, or a boolean and other types");
    }
    if (parts.every((part) => part.isStringLiteral())) {
      return enumOf(component, prop, parts.map((part) => part.value));
    }
    if (parts.length > 1) fail(component, prop, "this script does not know this union");
    if ((type.flags & ts.TypeFlags.Number) !== 0) return INT_PROPS.has(prop.name) ? "Int" : "Float";
    if (checker.isArrayType(type)) {
      return `Array<${haxeType(component, prop, checker.getTypeArguments(type)[0])}>`;
    }
    const [signature, overload] = type.getCallSignatures();
    if (signature !== undefined && type.getProperties().length === 0) {
      if (overload !== undefined) fail(component, prop, "the function has more than one signature");
      if ((signature.getReturnType().flags & ts.TypeFlags.Void) === 0) {
        fail(component, prop, "the function returns a value");
      }
      const parameters = signature.parameters.map((parameter) =>
        parameterType(component, prop, checker.getTypeOfSymbol(parameter)),
      );
      return parameters.length > 1
        ? `(${parameters.join(", ")})->Void`
        : `${parameters[0] ?? "Void"}->Void`;
    }
    return fail(component, prop, "this script does not know this type");
  }

  /** The full ReactNode type is the only one here with a portal. */
  function isReactNode(prop) {
    return prop.type.isUnion() && prop.type.types.some((part) => part.symbol?.name === "ReactPortal");
  }

  /** `string & {}` keeps known values in the editor, but takes any text. */
  function isOpenString(type) {
    return type.isIntersection() && type.types.some((part) => (part.flags & ts.TypeFlags.String) !== 0);
  }

  function fieldOf(component, prop) {
    const values = config.values[`${component}.${prop.name}`];
    let type;
    if (values === undefined) {
      type = haxeType(component, prop, prop.type);
    } else {
      use(`values ${component}.${prop.name}`);
      const known = new Set(
        (prop.type.isUnion() ? prop.type.types : [prop.type])
          .filter((part) => part.isStringLiteral())
          .map((part) => part.value),
      );
      const unknown = values.filter((value) => !known.has(value));
      if (unknown.length > 0) fail(component, prop, `it does not have the value ${unknown.join(", ")}`);
      type = enumOf(component, prop, values);
    }
    if (!/^[A-Za-z_]\w*$/.test(prop.name) || HAXE_KEYWORDS.has(prop.name)) {
      fail(component, prop, "Haxe cannot use this name for a field");
    }
    return prop.optional
      ? `\t@:ts.optional\n\tfinal ?${prop.name}:${type};`
      : `\tfinal ${prop.name}:${type};`;
  }

  /** Adds an extern. Components with the same props share one typedef. */
  function addExtern(comment, name, component, typedefName, fields) {
    const body = fields.join("\n");
    if (!typedefs.has(body)) {
      claim(typedefName, `the props of ${name}`);
      typedefs.set(body, typedefName);
    }
    claim(name, `the component ${name}`);
    externs.push(
      [
        `/** ${comment} */`,
        `@:jsRequire("${importPath}", "${component}")`,
        `@:genes.jsxComponentProps("${config.package}.${pascal(module)}.${typedefs.get(body)}")`,
        `extern class ${name} {}`,
      ].join("\n"),
    );
  }

  for (const { name, props } of components) {
    const omitted = (prop) =>
      [`${name}.${prop.name}`, `${module}/${prop.name}`].some((key) => {
        if (config.omit[key] === undefined) return false;
        use(`omit ${key}`);
        return true;
      });
    const kept = props.filter((prop) => !omitted(prop)).sort((a, b) => (a.name < b.name ? -1 : 1));
    const isField = props.some((prop) => FIELD_OWNERS.has(prop.owner));
    const childless = config.childless.includes(name);
    if (childless) use(`childless ${name}`);

    const own = kept.filter((prop) => prop.origin === "own" && prop.name !== "children" && prop.name !== "asChild");
    const elementProps = kept.filter((prop) => prop.origin === "element");
    const common = kept.filter(
      (prop) =>
        prop.origin === "shared" &&
        (COMMON_PROPS.includes(prop.name) || (isField && FIELD_PROPS.includes(prop.name))),
    );
    const fields = (list) => list.map((prop) => fieldOf(name, prop));

    const plain = fields([...own, ...elementProps, ...common]);
    // React gives `children` to each element, but a field takes none. If the
    // component declares its own children, their type must be the full ReactNode.
    const children = kept.find((prop) => prop.name === "children");
    if (children !== undefined && !childless && (!isField || children.origin === "own")) {
      if (!isReactNode(children)) fail(name, children, "this script knows only children of the type ReactNode");
      plain.push(fieldOf(name, children));
    }
    addExtern(`The \`${name}\` component.`, prefix + name, name, `${name}Props`, plain);

    const asChild = kept.find((prop) => prop.name === "asChild");
    if (asChild === undefined) continue;
    if (!asChild.inModule) {
      fail(name, asChild, "a package declares it, so the module does not promise that one child works");
    }
    // With asChild, the child element replaces the element of the component. So
    // this view takes exactly one element, and no props of the replaced one.
    imports.add("genes.react.Element");
    const slotted = fields([...own, ...common]).map((field) =>
      field.replace(/Event<js\.html\.\w+>/g, "Event<js.html.Element>"),
    );
    addExtern(
      `The \`${name}\` component with \`asChild\`: exactly one child element, which replaces the element of the component.`,
      `Slotted${name}`,
      name,
      `Slotted${name}Props`,
      [...slotted, "\tfinal asChild:Bool;", "\tfinal children:Element;"],
    );
  }

  return `${[
    `package ${config.package};`,
    [...imports].sort().map((name) => `import ${name};`).join("\n"),
    [
      `// Generated from the TypeScript types of ${module}.tsx by \`npm run bindings:ui:update\`.`,
      "// To change a prop, change the component and run the command again. If this copy",
      "// of the project does not have that command, change this file by hand.",
      "// Of the DOM props that React gives to all elements, it holds only the common ones.",
    ].join("\n"),
    ...enums.values(),
    ...[...typedefs].map(([body, name]) => `typedef ${name} = {\n${body}\n}`),
    ...externs,
  ].join("\n\n")}\n`;
}

/** Returns the text of each generated file by its path. */
export function generateUiExterns(configPath) {
  const directory = path.dirname(configPath);
  const config = {
    childless: [],
    omit: {},
    prefix: {},
    values: {},
    ...JSON.parse(fs.readFileSync(configPath, "utf8")),
  };
  const sources = config.modules.map((name) => path.join(directory, config.source, `${name}.tsx`));
  const { program, roots } = declarationProgram(path.join(directory, "tsconfig.json"), sources);

  const unused = new Set([
    ...config.childless.map((name) => `childless ${name}`),
    ...Object.keys(config.omit).map((key) => `omit ${key}`),
    ...Object.keys(config.values).map((key) => `values ${key}`),
  ]);
  const files = new Map();
  config.modules.forEach((module, index) => {
    const use = (key) => unused.delete(key);
    const { checker, components } = readComponents({ config, module, program, file: roots[index], use });
    files.set(
      path.join(directory, config.output, `${pascal(module)}.hx`),
      generateModule({ checker, components, config, module, use }),
    );
  });
  if (unused.size > 0) {
    throw new UiExternFailure(`ui-externs.json has entries that match nothing: ${[...unused].join("; ")}`);
  }

  const known = new Set([
    ...files.keys(),
    ...config.handwritten.map((name) => path.join(directory, config.output, `${name}.hx`)),
  ]);
  const unlisted = fs
    .readdirSync(path.join(directory, config.output))
    .filter((name) => name.endsWith(".hx") && !known.has(path.join(directory, config.output, name)));
  if (unlisted.length > 0) {
    throw new UiExternFailure(
      `${unlisted.join(", ")}: not generated, and not under \`handwritten\` in ui-externs.json`,
    );
  }
  return files;
}

/** Returns the path and the new text of each generated file that differs on disk. */
export function staleFiles(configPath) {
  return [...generateUiExterns(configPath)].filter(
    ([file, text]) => !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text,
  );
}

function main(mode) {
  if (mode !== "update" && mode !== "check") {
    throw new UiExternFailure("usage: ui-externs.mjs update|check");
  }
  const changed = staleFiles(CONFIG_PATH);
  if (mode === "update") {
    for (const [file, text] of changed) fs.writeFileSync(file, text);
  } else if (changed.length > 0) {
    throw new UiExternFailure(
      `these files do not match their components; run npm run bindings:ui:update and read the diff:\n${changed
        .map(([file]) => path.relative(ROOT, file))
        .join("\n")}`,
    );
  }
  console.log(
    mode === "update"
      ? `[ui-externs] OK: ${changed.length} file(s) written`
      : "[ui-externs] OK: the generated files match their components",
  );
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    if (!(error instanceof UiExternFailure)) throw error;
    console.error(`[ui-externs] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}

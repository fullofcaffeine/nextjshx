/**
 * The process that lints the generated modules: `node react-lint-runner.js
 * <request file>`. It prints one ReactLintReport as JSON and exits with 0,
 * also when it has findings. Any other exit code means that it could not run.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import type { ESLint, Linter } from "eslint";

import {
  REACT_LINT_RULES,
  type ReactLintFinding,
  type ReactLintReport,
  type ReactLintRequest,
  type ReactLintUnchecked,
} from "./react-lint-report.js";

/** The first line of a message; React's purity rule adds a code frame. */
function firstLine(message: string): string {
  return message.split("\n")[0]?.trim() ?? "";
}

async function main(requestFile: string): Promise<ReactLintReport> {
  // The CLI wrote this private file in the same command, from typed values.
  const request = JSON.parse(
    readFileSync(requestFile, "utf8"),
  ) as ReactLintRequest;
  // A path that is known only at run time has no static type, so each import
  // names the type that the package declares. A wrong package fails below: the
  // constructor, the parser, or a missing rule makes ESLint throw.
  const load = async (file: string) => import(pathToFileURL(file).href);
  const eslint = (await load(request.modules.eslint)) as {
    readonly ESLint: typeof ESLint;
  };
  const parser = (await load(request.modules.parser)) as {
    readonly default?: Linter.Parser;
  } & Linter.Parser;
  const plugin = (await load(request.modules.plugin)) as {
    readonly default?: ESLint.Plugin;
  } & ESLint.Plugin;

  const linter = new eslint.ESLint({
    cwd: request.root,
    // Generated code answers to these rules only. An ESLint configuration of
    // the application or a disabling comment cannot switch them off.
    overrideConfigFile: true,
    allowInlineConfig: false,
    ignore: false,
    overrideConfig: [
      {
        files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
        languageOptions: {
          parser: parser.default ?? parser,
          parserOptions: {
            ecmaFeatures: { jsx: true },
            ecmaVersion: "latest",
            sourceType: "module",
            // The parser prints this warning to stdout, where the report goes.
            warnOnUnsupportedTypeScriptVersion: false,
          },
        },
        plugins: { "react-hooks": plugin.default ?? plugin },
        rules: Object.fromEntries(
          REACT_LINT_RULES.map((rule) => [rule, "error" as const]),
        ),
      },
    ],
  });

  const findings: ReactLintFinding[] = [];
  const unchecked: ReactLintUnchecked[] = [];
  for (const file of request.files) {
    const absolute = path.join(request.root, ...file.split("/"));
    const results = await linter.lintText(readFileSync(absolute, "utf8"), {
      filePath: absolute,
    });
    const messages = results.flatMap((result) => result.messages);
    if (results.length !== 1) {
      unchecked.push({ file, message: "ESLint returned no result" });
    }
    for (const message of messages) {
      const rule = REACT_LINT_RULES.find((name) => name === message.ruleId);
      if (rule === undefined) {
        // A parse error or "File ignored": ESLint did not apply the rules.
        unchecked.push({
          file,
          message: `${message.line ?? 1}:${message.column ?? 1} ${firstLine(message.message)}`,
        });
      } else {
        findings.push({
          file,
          line: message.line,
          column: message.column,
          rule,
          message: firstLine(message.message),
        });
      }
    }
  }
  return { files: request.files, findings, unchecked };
}

const requestFile = process.argv[2];
if (requestFile === undefined) {
  throw new Error("react-lint-runner needs a request file");
}
process.stdout.write(`${JSON.stringify(await main(requestFile))}\n`);

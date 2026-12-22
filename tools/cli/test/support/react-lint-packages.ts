import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Lint packages that resolve, for tests in which nothing really lints. */
export function installFakeReactLint(
  root: string,
  eslintVersion = "10.16.0",
): void {
  for (const [name, version] of [
    ["eslint", eslintVersion],
    ["@typescript-eslint/parser", "8.74.0"],
    ["eslint-plugin-react-hooks", "7.1.1"],
  ] as const) {
    const directory = path.join(root, "node_modules", name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, "package.json"),
      `${JSON.stringify({ name, version })}\n`,
      "utf8",
    );
    writeFileSync(path.join(directory, "index.js"), "", "utf8");
  }
}

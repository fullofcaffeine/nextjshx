import { createHash } from "node:crypto";

import type { GeneratedOutputManifest } from "../../src/index.js";

/**
 * The bytes of a version 2 ownership manifest that lists the same adapters
 * as `current`. Version 2 lists no Genes compiler file, so dev must publish
 * the plan first and write version 3. The CLI reads version 2 but never
 * writes it, so the tests make it here. The CLI tests and
 * scripts/testing/dev-loop.mjs share this helper.
 */
export function versionTwoManifest(current: GeneratedOutputManifest): string {
  const canonical = [...current.outputs]
    .sort((left, right) =>
      Buffer.from(left.path).compare(Buffer.from(right.path)),
    )
    .map((output) => `${output.path}\0${output.sha256}\n`)
    .join("");
  return `${JSON.stringify(
    {
      protocol: current.protocol,
      version: 2,
      generation: createHash("sha256")
        .update(`${current.outputProfileFingerprint}\n${canonical}`)
        .digest("hex"),
      nextVersion: current.nextVersion,
      genesVersion: current.genesVersion,
      outputProfile: current.outputProfile,
      outputProfileFingerprint: current.outputProfileFingerprint,
      outputs: current.outputs,
    },
    null,
    2,
  )}\n`;
}

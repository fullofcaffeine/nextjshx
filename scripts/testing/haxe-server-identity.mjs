/**
 * Checks that the program that answers on a port is the Haxe compilation
 * server (`haxe --wait <port>`) that this script started.
 *
 * Why: a script finds a free port and then starts a server on it. Another
 * program can start to listen on that port between these two steps. Then
 * that program answers every `haxe --connect <port>` call of the script, and
 * the server cannot listen. On 2026-12-16, an HTTP server on the host
 * answered a D7 warm question with "HTTP/1.1 505 HTTP Version Not Supported",
 * and that answer went into a first recording (nxhx-s8y.2.18).
 * What: the script gives each server a new random id in the environment
 * variable SERVER_ID_VARIABLE, only in the environment of that server. The
 * check asks through `haxe --connect <port>`, as a build or a question does,
 * for that id: an init macro prints the variable from the environment of the
 * program that runs it. So only the server that the script started can print
 * the id. A script checks once before its first request to a server and once
 * after its last one. The server listens on the port from the first check to
 * the second one, and a connection goes to the process that listens on its
 * exact address, so every request between the checks went to that server.
 * How: scripts/benchmarks/d7-editor.mjs checks each warm server, and
 * scripts/testing/compiler-server.mjs checks each server of its sequences.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The environment variable that holds the id of a server that a script starts. */
export const SERVER_ID_VARIABLE = "NXHX_HAXE_SERVER_ID";
/** The Haxe module whose init macro prints the id in the environment of the server that runs it. */
const MODULE = "HaxeServerId";
const MODULE_SOURCE = [
  "// Written by scripts/testing/haxe-server-identity.mjs for the identity check of a compilation server.",
  "function print():Void {",
  `\tSys.println("${SERVER_ID_VARIABLE}=" + Sys.getEnv("${SERVER_ID_VARIABLE}"));`,
  "}",
  "",
].join("\n");

/** The first line of an output that is not empty, or "(no output)". */
const firstLine = (output) => output.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "(no output)";

/** A new id for a server, and the environment entry that gives it to that server. */
export function newServerIdentity() {
  const id = randomUUID();
  return { id, env: { [SERVER_ID_VARIABLE]: id } };
}

/**
 * Asks the program that answers on `port` for its id. `run(args)` runs the
 * pinned `haxe` with `args` and resolves to `{ output }`, its stdout and
 * stderr. Resolves to null when the program printed `id`. Otherwise it
 * resolves to the failure message, which names the port and shows the answer
 * through `show(output)` (by default, its first line). The module of the
 * macro is in a temporary folder, which the check deletes.
 */
export async function checkServerIdentity({ port, id, run, show = firstLine }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-server-id-"));
  try {
    fs.writeFileSync(path.join(folder, `${MODULE}.hx`), MODULE_SOURCE);
    const { output } = await run(["--connect", String(port), "-cp", folder, "--macro", `${MODULE}.print()`]);
    if (output.split("\n").some((line) => line.trim() === `${SERVER_ID_VARIABLE}=${id}`)) return null;
    return (
      `the program that answers on port ${port} is not the haxe --wait ${port} that this script started, so the ` +
      `script uses none of its answers; it answered the identity check with: ${show(output)}`
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

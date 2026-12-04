// Starts the built app in D8_APP_DIR with `next start` on a free loopback
// port, for the placeholder hidden tests. The D8 runner sets D8_APP_DIR and
// runs these tests from outside the fixture.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function startApp() {
  const app = process.env.D8_APP_DIR;
  if (app === undefined) throw new Error("D8_APP_DIR is not set; the D8 runner sets it");
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "d8-placeholder-"));
  const child = spawn(process.execPath, [path.join(app, "node_modules/next/dist/bin/next"), "start", ".", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: app,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", FIELD_LEDGER_DATA_DIR: data },
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    fs.rmSync(data, { recursive: true, force: true });
  };
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      // Any answer, even a 404, means that the server is up.
      await fetch(`${base}/__d8_ready`, { signal: AbortSignal.timeout(2_000) });
      return { base, stop };
    } catch (error) {
      if (Date.now() > deadline || child.exitCode !== null) {
        await stop();
        throw new Error(`next start did not answer: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

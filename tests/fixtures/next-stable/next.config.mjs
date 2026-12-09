/** @type {import("next").NextConfig} */
const nextConfig = {
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
    // The pinned TypeScript 6 compatibility package exposes `tsc6`; use its
    // compiler API so Next does not search for a different `tsc` executable.
    useTypeScriptCli: false,
  },
};

export default nextConfig;

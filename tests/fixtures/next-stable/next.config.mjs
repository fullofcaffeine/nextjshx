/** @type {import("next").NextConfig} */
const nextConfig = {
  experimental: {
    // Keep builds offline: no npm upgrade check when an AI agent runs them.
    agentUpgrade: false,
    // The pinned TypeScript 6 compatibility package exposes `tsc6`; use its
    // compiler API so Next does not search for a different `tsc` executable.
    useTypeScriptCli: false,
  },
};

export default nextConfig;

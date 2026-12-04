/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep dev runs clean: no AGENTS.md when an AI agent runs `next dev`.
  agentRules: false,
  cacheComponents: true,
  experimental: {
    // Keep builds offline: no npm upgrade check when an AI agent runs them.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  typedRoutes: true,
};

export default nextConfig;

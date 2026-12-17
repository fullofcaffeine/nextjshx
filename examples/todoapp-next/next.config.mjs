/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep dev runs clean: otherwise `next dev` writes its agent rules into
  // AGENTS.md each time it starts, for a person, an AI agent, or CI.
  agentRules: false,
  cacheComponents: true,
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  // Prefetch one shared App Shell per route, as Next recommends for a new
  // Cache Components app. Next warns at each start when this is not set.
  partialPrefetching: true,
  typedRoutes: true,
};

export default nextConfig;

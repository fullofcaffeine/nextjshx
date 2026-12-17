/** @type {import('next').NextConfig} */
const nextConfig = {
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

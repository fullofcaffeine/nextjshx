/** @type {import('next').NextConfig} */
const nextConfig = {
  cacheComponents: true,
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  typedRoutes: true,
};

export default nextConfig;

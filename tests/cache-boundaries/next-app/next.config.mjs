/** @type {import('next').NextConfig} */
const nextConfig = {
  cacheComponents: true,
  experimental: {
    // Keep builds offline: no npm upgrade check when an AI agent runs them.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  typedRoutes: true,
};

export default nextConfig;

/** @type {import('next').NextConfig} */
const nextConfig = {
  typedRoutes: true,
  experimental: {
    // Keep builds offline: no npm upgrade check when an AI agent runs them.
    agentUpgrade: false,
    useTypeScriptCli: false,
    serverActions: {
      bodySizeLimit: "2kb",
    },
  },
};

export default nextConfig;

/** @type {import('next').NextConfig} */
const nextConfig = {
  typedRoutes: true,
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
    useTypeScriptCli: false,
    serverActions: {
      bodySizeLimit: "2kb",
    },
  },
};

export default nextConfig;

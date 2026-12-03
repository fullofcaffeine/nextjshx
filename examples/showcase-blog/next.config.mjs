const nextConfig = {
  experimental: {
    // Keep builds offline: no npm upgrade check when an AI agent runs them.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  reactStrictMode: true,
  transpilePackages: ["@nextjshx/showcase-ui"],
  typedRoutes: true,
};

export default nextConfig;

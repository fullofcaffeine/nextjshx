const nextConfig = {
  // Keep dev runs clean: no AGENTS.md when an AI agent runs `next dev`.
  agentRules: false,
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

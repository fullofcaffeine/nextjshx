const nextConfig = {
  // Keep dev runs clean: otherwise `next dev` writes its agent rules into
  // AGENTS.md each time it starts, for a person, an AI agent, or CI.
  agentRules: false,
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
    useTypeScriptCli: false,
  },
  reactStrictMode: true,
  transpilePackages: ["@nextjshx/showcase-ui"],
  typedRoutes: true,
};

export default nextConfig;

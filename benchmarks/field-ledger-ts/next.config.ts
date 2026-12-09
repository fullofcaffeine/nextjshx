import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep dev runs clean: otherwise `next dev` writes its agent rules into
  // AGENTS.md each time it starts, for a person, an AI agent, or CI.
  agentRules: false,
  cacheComponents: true,
  experimental: {
    // Keep runs offline and clean: no npm upgrade check, and no upgrade
    // instructions that `next dev` writes into AGENTS.md each time it starts.
    agentUpgrade: false,
  },
  reactCompiler: true,
  typedRoutes: true,
};

export default nextConfig;

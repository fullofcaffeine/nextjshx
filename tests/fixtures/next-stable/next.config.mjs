/** @type {import("next").NextConfig} */
const nextConfig = {
  // The pinned TypeScript 6 compatibility package exposes `tsc6`; use its
  // compiler API so Next does not search for a different `tsc` executable.
  experimental: {
    useTypeScriptCli: false,
  },
};

export default nextConfig;

/** @type {import('next').NextConfig} */
const nextConfig = {
  typedRoutes: true,
  experimental: {
    useTypeScriptCli: false,
    serverActions: {
      bodySizeLimit: "2kb",
    },
  },
};

export default nextConfig;

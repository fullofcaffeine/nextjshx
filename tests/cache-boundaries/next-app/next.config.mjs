/** @type {import('next').NextConfig} */
const nextConfig = {
  cacheComponents: true,
  experimental: {
    useTypeScriptCli: false,
  },
  typedRoutes: true,
};

export default nextConfig;

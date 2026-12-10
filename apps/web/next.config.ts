import type { NextConfig } from 'next';

const API = process.env.APPLYER_API ?? 'http://127.0.0.1:8787';
const nextConfig: NextConfig = {
  transpilePackages: ['@applyer/shared', '@applyer/ui'],
  // Phone access: the Cloudflare tunnel points at this web server, which forwards API calls to the
  // loopback-only API. The API itself decides what a remote caller may do (apps/api/src/remote.ts).
  async rewrites() { return [{ source: '/v1/:path*', destination: `${API}/v1/:path*` }]; },
  allowedDevOrigins: ['*.trycloudflare.com'],
};
export default nextConfig;

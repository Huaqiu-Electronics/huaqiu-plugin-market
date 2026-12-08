/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output keeps the production image small (spec §10) and is what
  // the Dockerfile copies. `outputFileTracingRoot` is left at the project root.
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  // Artifact URLs are absolute and served by Datastream, so `next/image` cannot
  // optimize them; the marketplace renders plain <img> for icons instead.
  images: { unoptimized: true },
}

export default nextConfig

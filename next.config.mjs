/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['exceljs', '@prisma/client', 'bcryptjs'],
  experimental: { serverActions: { bodySizeLimit: '10mb' } },
  // NEXT_DIST_DIR lets the throw-away check server use its own build directory
  distDir: process.env.NEXT_DIST_DIR || '.next',
};

export default nextConfig;

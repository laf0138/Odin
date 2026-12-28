import type { NextConfig } from 'next';

const buildStamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';

const BASE_PATH = process.env.BASE_PATH ?? '';

const nextConfig: NextConfig = {
  output: 'export',
  // Set BASE_PATH=/Odin for GitHub Pages; leave unset for local/root hosting.
  basePath: BASE_PATH,
  env: {
    NEXT_PUBLIC_BUILD_STAMP: buildStamp,
    NEXT_PUBLIC_BASE_PATH: BASE_PATH,
  },
};

export default nextConfig;

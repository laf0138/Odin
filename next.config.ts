import type { NextConfig } from 'next';

const buildStamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_STAMP: buildStamp,
  },
};

export default nextConfig;

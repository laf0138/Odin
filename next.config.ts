import type { NextConfig } from 'next';

const buildStamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';

const nextConfig: NextConfig = {
  output: 'export',
  // GitHub Pages serves from /Odin/ — set basePath so assets resolve correctly.
  basePath: process.env.GITHUB_PAGES ? '/Odin' : '',
  env: {
    NEXT_PUBLIC_BUILD_STAMP: buildStamp,
  },
};

export default nextConfig;

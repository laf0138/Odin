import type { NextConfig } from 'next';

const buildStamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';

const nextConfig: NextConfig = {
  webpack(config) {
    config.plugins.push(
      new (require('webpack').DefinePlugin)({
        __BUILD_STAMP__: JSON.stringify(buildStamp),
      })
    );
    return config;
  },
};

export default nextConfig;

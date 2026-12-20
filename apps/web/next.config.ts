import type { NextConfig } from "next";
import { dependencies } from "./package.json";

const nextConfig: NextConfig = {
  output: "export",
  transpilePackages: Object.keys(dependencies).filter((name) =>
    name.startsWith("@zora/addon-"),
  ),
  webpack(config) {
    // Add-ons expose TypeScript sources with NodeNext .js import specifiers.
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
  env: {
    NEXT_PUBLIC_SERVER_BASE_URL: process.env.NEXT_PUBLIC_SERVER_BASE_URL,
  },
};

export default nextConfig;

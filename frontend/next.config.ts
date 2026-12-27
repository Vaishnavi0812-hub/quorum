import type { NextConfig } from "next";

// Static export: the FastAPI backend serves the built `out/` directory, so the
// whole product deploys as one free web service. Cache Components and Partial
// Prefetching are not supported with `output: "export"` (see
// node_modules/next/dist/docs/01-app/02-guides/static-exports.md).
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

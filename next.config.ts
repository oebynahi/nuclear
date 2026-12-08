import type { NextConfig } from "next";
const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["pdfkit", "pdf-parse", "@napi-rs/canvas", "bullmq"],
  outputFileTracingIncludes: {
    // PDF.js loads its Node worker dynamically, so the route trace must include it explicitly.
    "/workspace": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
};
export default config;

import type { NextConfig } from "next";
const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["pdfkit", "pdf-parse", "@napi-rs/canvas", "bullmq"],
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
};
export default config;

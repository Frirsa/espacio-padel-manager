import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/copias/codigo": ["./.copia-integral/codigo.zip"],
  },
};

export default nextConfig;

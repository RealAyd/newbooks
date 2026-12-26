import type { NextConfig } from 'next';

const config: NextConfig = {
  // These load WASM, native or worker files at runtime and must not be bundled.
  serverExternalPackages: ['@electric-sql/pglite', 'pg', 'pptxgenjs', 'unpdf', 'nodemailer'],
  // The migrations are read from disk at start-up.
  outputFileTracingIncludes: { '/**': ['./src/server/db/migrations/*.sql'] },
  // Files go up four at a time, at up to 10 MB each. Both limits apply, and going over the second one would cut a file short without an error.
  experimental: { serverActions: { bodySizeLimit: '44mb' }, proxyClientMaxBodySize: '44mb', agentUpgrade: false },
  // Next.js would otherwise write files for coding agents into the repository.
  agentRules: false,
  poweredByHeader: false,
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ];
    return [
      { source: '/:path*', headers: common },
      // For a year, a browser that has been here over HTTPS won't go back to plain HTTP. It takes no notice of this over plain HTTP.
      { source: '/:path*', has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https.*' }], headers: [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] },
      // Pages get their own policy in src/proxy.ts. What is left here are downloads and answers, which never need to load anything.
      { source: '/((?!api/documents/).*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }, { key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }] },
      // An invoice is shown beside the form it is checked against, so NewBooks itself may frame a stored file. Nothing else may.
      { source: '/api/documents/:id', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }, { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" }] },
      // Accounts and computations are whole pages of their own. They are shown as they are, and can't run or load anything.
      { source: '/api/yearly/:path*', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }] },
    ];
  },
};
export default config;

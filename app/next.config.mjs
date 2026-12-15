/** @type {import('next').NextConfig} */
const nextConfig = {
  // Runs under a plain `node server.js` on any host — no platform runtime required.
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    // Security headers on every response. The CSP allows inline styles because the app ships
    // styled-jsx-free CSS but Next injects small inline style tags; scripts are same-origin
    // plus Next's own inline bootstrap, which needs 'unsafe-inline' unless nonces are wired.
    const csp = [
      "default-src 'self'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"),
      "connect-src 'self'",
      "font-src 'self' data:",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'self'",
    ].join('; ');
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: csp },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ],
    }];
  },
  experimental: { serverActions: { bodySizeLimit: '10mb' } },
};
export default nextConfig;

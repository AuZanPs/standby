import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          SIGNING_SECRET: 'test-signing-secret-0123456789abcdef0123456789',
          APP_URL: 'http://localhost:5173',
          DODO_PAYMENTS_API_KEY: 'test_key',
          // base64 of "webhook-test-secret"
          DODO_PAYMENTS_WEBHOOK_KEY: 'whsec_d2ViaG9vay10ZXN0LXNlY3JldA==',
          DODO_PRODUCT_PASS: 'pdt_pass',
          DODO_PRODUCT_STUDIO: 'pdt_studio',
        },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
});

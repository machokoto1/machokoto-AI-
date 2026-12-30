# machokoto-AI-

## Deploy the chat Worker

The `Deploy Machokoto AI Worker` workflow runs after changes to the Worker or
Wrangler configuration, and can also be started manually. Add these repository
Actions secrets before deployment:

- `CLOUDFLARE_API_TOKEN` with permission to deploy Workers and Durable Objects.
- `CLOUDFLARE_ACCOUNT_ID` for the Cloudflare account hosting `machokoto-ai`.

The Worker also needs an existing `GEMINI_API_KEY` or `GEMINI_API_KEY_2` secret
in Cloudflare. Wrangler configures the `RATE_LIMITER` Durable Object binding and
its initial SQLite migration.
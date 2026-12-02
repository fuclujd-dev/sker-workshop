# Sker Workshop Upload & Download API (`api.skerworkshop.xyz`)

Provides a mod.io-compatible API + direct `.skermap` CDN backed by **Cloudflare Workers + R2** (10 GB free storage, zero egress fees) so creators can auto-upload from **SkerMapStudio** and players download directly from `api.skerworkshop.xyz` (not GitHub).

## Deploy in 3 Commands
```bash
cd E:\QuantaDev-ZombiesBridge\sker-workshop\worker
npx wrangler login
npx wrangler r2 bucket create sker-workshop-maps
npx wrangler secret put UPLOAD_TOKEN
npx wrangler deploy
```
Then in Cloudflare Dashboard → **Workers & Pages** → `sker-workshop-api` → **Settings → Domains & Routes**, add custom domain `api.skerworkshop.xyz` (and add a `CNAME` `api` -> `sker-workshop-api.<your-subdomain>.workers.dev` in Porkbun if DNS isn't on Cloudflare).

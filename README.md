# Sker Workshop (`skerworkshop.xyz`)

Static GitHub Pages storefront & JSON catalog API for **Sker Ritual** custom maps (`SkerCustomMapsLauncher` / `QuantaDev ZombiesBridge`).

## 1. Push to GitHub (`fuclujd-dev/sker-workshop`)
```bash
cd E:\QuantaDev-ZombiesBridge\sker-workshop
git init
git add .
git commit -m "Initial Sker Workshop GitHub Pages site"
git branch -M main
git remote add origin https://github.com/fuclujd-dev/sker-workshop.git
git push -u origin main
```

## 2. Enable GitHub Pages
1. Open **https://github.com/fuclujd-dev/sker-workshop/settings/pages**.
2. Under **Build and deployment**, set **Source** = `Deploy from a branch`, **Branch** = `main` / `/ (root)`.
3. Under **Custom domain**, enter `skerworkshop.xyz` and click **Save** (this repo already includes `CNAME`).
4. Once DNS propagates, check **Enforce HTTPS**.

## 3. Configure Porkbun DNS for `skerworkshop.xyz`
In your **Porkbun** DNS Records for `skerworkshop.xyz`, delete any default `ALIAS`/`URL` parking records and add:
- **A** `@` -> `185.199.108.153`
- **A** `@` -> `185.199.109.153`
- **A** `@` -> `185.199.110.153`
- **A** `@` -> `185.199.111.153`
- **CNAME** `www` -> `fuclujd-dev.github.io`

## 4. Uploading `.skermap` Files (No 100 MB Git Limit)
Upload `.skermap` packages as **GitHub Release** assets under `https://github.com/fuclujd-dev/sker-workshop/releases` (e.g., tag `maps-v1`), then paste the release asset URL into `api/v1/maps.json` (`modfile.download.binary_url`). Both the website and `SkerCustomMapsLauncher` read `https://skerworkshop.xyz/api/v1/maps.json` automatically.

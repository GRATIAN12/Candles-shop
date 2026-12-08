# Deploying LumiVeda Candles for a Candle Shop Owner (24/7 Public Website)

## Why Temporary Tunnel Links Stop Working (`DNS_PROBE_FINISHED_NXDOMAIN`)
A `trycloudflare.com` quick tunnel only works while **your computer is awake** and the `cloudflared` process is running. As soon as your PC restarts or sleeps, that temporary URL disappears (`NXDOMAIN`).

To give a candle shop owner their **own permanent 24/7 public website** (working on mobile data and any Wi-Fi anywhere), deploy this folder to a cloud host with Node.js 22+ and persistent storage for SQLite (`data/lumiveda.db`).

---

## Option 1: Deploy to Railway or Fly.io (Recommended — Keeps Orders & Reviews Saved)
Because this app stores orders, users, and reviews in SQLite (`data/lumiveda.db`), choose a host with a **persistent disk/volume** mounted at `/app/data`:

### Railway
1. Push `c:\MCA\Projects\Candles` to a GitHub repository.
2. Create a new project on **Railway** -> **Deploy from GitHub repo** (uses the included `Dockerfile`).
3. Add a **Volume** mounted at `/app/data`.
4. Set **Variables**:
   - `DATA_DIR=/app/data`
   - `ADMIN_PASSWORD=<shop-owners-secret-password>`
   - `MERCHANT_UPI_ID=<shop-owners-upi-id>`
   - `MERCHANT_NAME=<shop-owners-name>`
   - `SHOP_NAME=<shop-name>`
5. Railway gives a permanent `https://<shop-name>.up.railway.app` URL (and supports adding a custom `.com` / `.in` domain).

### Render
1. Push `c:\MCA\Projects\Candles` to GitHub.
2. In Render, click **New + -> Blueprint** (uses `render.yaml`).
3. Note: Render's **Free** tier has an ephemeral filesystem (orders reset when the service sleeps/redeploys). Upgrade to a Starter plan + attach a Persistent Disk at `/opt/render/project/src/data` (`DATA_DIR=/opt/render/project/src/data`) for permanent order history.

---

## Seller Admin Portal
- URL: `https://<your-domain>/admin.html`
- Features: Verify UPI UTR payments, 1-click **Confirm & Pack Now**, push **Reached Delivery Hub**, **Picked by Delivery Partner** (name & phone), **Delivered**, and manage candle stock.

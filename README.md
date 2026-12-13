# Chop Counter — Real-Time Stamp Counter PWA

Real-time, 100% on-device camera PWA that detects, counts, and highlights chopped/stamped blocks on stamp rally cards.

- **Live App:** https://chop.usdollar.win
- **Hosting:** Cloudflare Workers (Static Assets, Worker name `chop-counter`)
- **Repository:** https://github.com/rolandtalk/chop-counter

## Features

- **Real-Time Live Lens:** Point a smartphone camera at a stamp card for live perspective-locked counting (~3–10 ms/frame in pure JavaScript).
- **AR Block Highlights & Large Count Display:** Highlights every stamped block in 3D perspective with count badges (`1..N`) plus a large real-time count overlay in the bottom-right corner of the card.
- **Reward Milestones:** Tracks card milestones (`5 / 10 / 15 / 20 關`) automatically.
- **Mobile Camera Controls:** Uncropped portrait full-sensor capture, thumb-level rear lens switcher, hardware zoom stops, torch toggle, freeze/resume frame inspection, and tap-any-block manual override.
- **Offline PWA:** Installable to Home Screen with network-first Service Worker caching.

## Development

```bash
npm run dev     # Start local dev server at http://127.0.0.1:4173
npm test        # Run 8-scenario automated CV verification suite
npm run deploy  # Deploy ./public to https://chop.usdollar.win via Cloudflare cf CLI
```

## Project Structure

```
public/                  # Static PWA web root deployed to Cloudflare Workers
  index.html
  styles.css
  manifest.webmanifest
  sw.js
  _headers
  assets/
  src/
    app.js
    cv/                  # Pure-JS computer vision engine
    ui/                  # Live canvas AR overlay renderer
cloudflare.config.ts     # Cloudflare Workers Static Assets & custom domain config
server.mjs               # Zero-dependency local dev server
tests/verify_cv.mjs      # Automated CV regression test suite
```

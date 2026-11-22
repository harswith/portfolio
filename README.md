# harswith.com

Personal portfolio for Harswith Buchireddy. Plain HTML/CSS/JS (no build step) plus one Vercel serverless function for the Spotify "now playing" widget.

```
index.html              page content
css/style.css           styles (red accent: --red in :root)
js/main.js              loader, sticky nav, hero slider, scroll reveals, counters, Spotify widget
api/now-playing.js      Vercel function: GET /api/now-playing
scripts/get-spotify-token.js   one-time helper to get your Spotify refresh token
assets/                 favicon, placeholder profile image, project art
```

## Run locally

```
npx vercel dev        # serves the site and /api/now-playing
# or, without the Spotify widget:
python3 -m http.server 8000
```

# Demo guide generator

Rebuilds `docs/Capitol_File_Demo_Guide_*.pdf` from live screenshots of the production portal.

```bash
cd scripts/demo-guide
npm init -y && npm i playwright-core@1.58   # uses the Chromium already cached by Playwright
node capture.js                              # screenshots + red-mark boxes into shots/ (runs one AI briefing, ~1 min)
mkdir -p jpg && for f in shots/*.png; do sips -s format jpeg -s formatOptions 82 --resampleWidth 2160 "$f" --out "jpg/$(basename "$f" .png).jpg"; done
node build.js ../../docs/Capitol_File_Demo_Guide.pdf
```

Prospect figures in `build.js` (PROSPECTS) are hard-coded from the production data on 02 Dec 2026; refresh them before re-issuing the guide.

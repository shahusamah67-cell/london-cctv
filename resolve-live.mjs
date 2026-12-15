// Auto-finder: keeps every YouTube camera in cams.json pointed at its channel's current live stream.
// Runs hourly from .github/workflows/find-live.yml. Node 20+, no dependencies.
import { readFile, writeFile } from "node:fs/promises";

const FILE = new URL("./cams.json", import.meta.url);
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  "Cookie": "CONSENT=YES+1; SOCS=CAI",
};

async function page(url) {
  const r = await fetch(url, { headers: HEADERS, redirect: "follow" });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

function initialData(html) {
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s) || html.match(/ytInitialData"\] = (\{.*?\});/s);
  return m ? JSON.parse(m[1]) : null;
}

// Collect {id, title, live} for every video card on a channel's Live tab (old and new layouts).
function liveVideos(data) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== "object") return;
    const v = o.videoRenderer || o.gridVideoRenderer;
    if (v && v.videoId) {
      const s = JSON.stringify(v);
      out.push({
        id: v.videoId,
        title: (v.title?.runs || []).map((x) => x.text).join("") || v.title?.simpleText || "",
        live: /BADGE_STYLE_TYPE_LIVE_NOW|"style":"LIVE"/.test(s) && !v.upcomingEventData,
      });
    }
    const l = o.lockupViewModel;
    if (l && l.contentId) {
      const s = JSON.stringify(l);
      out.push({
        id: l.contentId,
        title: l.metadata?.lockupMetadataViewModel?.title?.content || "",
        live: /LIVE_NOW|THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE|"text":"LIVE"/.test(s) && !/upcoming|Scheduled for/i.test(s),
      });
    }
    for (const k in o) walk(o[k]);
  };
  walk(data);
  return out;
}

const cfg = JSON.parse(await readFile(FILE, "utf8"));
const cache = new Map();
let changed = 0;

for (const city of cfg.cities) {
  for (const cam of city.cams) {
    if (cam.type !== "yt" || !cam.channel) continue;
    try {
      if (!cache.has(cam.channel)) {
        const html = await page(`https://www.youtube.com/${cam.channel}/streams`);
        const channelId = (html.match(/"externalId":"(UC[\w-]{22})"/) || [])[1];
        cache.set(cam.channel, { vids: liveVideos(initialData(html)), channelId });
      }
      const { vids, channelId } = cache.get(cam.channel);
      if (channelId && cam.channelId !== channelId) { cam.channelId = channelId; changed++; }
      const re = cam.match ? new RegExp(cam.match.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
      const pick = vids.find((v) => v.live && (!re || re.test(v.title)));
      if (pick && pick.id !== cam.id) {
        console.log(`${city.name} / ${cam.name}: ${cam.id} -> ${pick.id} (${pick.title})`);
        cam.id = pick.id; changed++;
      } else if (!pick) {
        console.log(`${city.name} / ${cam.name}: no live match found, keeping ${cam.id}`);
      }
    } catch (e) {
      console.log(`${city.name} / ${cam.name}: ${e.message}`);
    }
  }
}

if (changed) {
  cfg.updated = new Date().toISOString();
  await writeFile(FILE, JSON.stringify(cfg, null, 2) + "\n");
}
console.log(changed ? `Updated ${changed} field(s).` : "No changes.");

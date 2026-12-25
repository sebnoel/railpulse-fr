#!/usr/bin/env node
/**
 * refresh-schedule.js
 * Télécharge le GTFS statique SNCF, extrait les trains du jour,
 * et pousse le planning dans Cloudflare KV (static_schedule_v1).
 *
 * Usage:
 *   node scripts/refresh-schedule.js [GTFS_ZIP_URL]
 *
 * Si aucune URL n'est passée, le script essaie de trouver automatiquement
 * le GTFS TGV/IC sur transport.data.gouv.fr
 */

const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const readline = require("readline");

const KV_NAMESPACE_ID = "53559c6cb1bf4b44b771546abaa884fa";
const WORKER_DIR = path.join(__dirname, "..", "worker");

// ── Helpers ──────────────────────────────────────────────────────────

function fetch(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    mod.get(url, { headers: { "User-Agent": "RailpulseFR/1.0" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetch(res.headers.location).then(resolve, reject);
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    }).on("error", reject);
  });
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const doReq = (u) => {
      mod.get(u, { headers: { "User-Agent": "RailpulseFR/1.0" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const loc = res.headers.location;
          const m2 = loc.startsWith("https") ? https : http;
          return m2.get(loc, { headers: { "User-Agent": "RailpulseFR/1.0" } }, (r2) => {
            const ws = fs.createWriteStream(dest);
            r2.pipe(ws);
            ws.on("finish", () => resolve(r2.statusCode));
            ws.on("error", reject);
          }).on("error", reject);
        }
        const ws = fs.createWriteStream(dest);
        res.pipe(ws);
        ws.on("finish", () => resolve(res.statusCode));
        ws.on("error", reject);
      }).on("error", reject);
    };
    doReq(url);
  });
}

function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { inQuotes = !inQuotes; continue; }
    if (c === "," && !inQuotes) { fields.push(current.trim()); current = ""; continue; }
    current += c;
  }
  fields.push(current.trim());
  return fields;
}

async function readCsvFile(filepath) {
  if (!fs.existsSync(filepath)) return { headers: [], rows: [] };
  const rl = readline.createInterface({ input: fs.createReadStream(filepath), crlfDelay: Infinity });
  let headers = null;
  const rows = [];
  for await (const line of rl) {
    if (!headers) { headers = parseCsvLine(line); continue; }
    const fields = parseCsvLine(line);
    if (fields.length < headers.length) continue;
    const obj = {};
    for (let i = 0; i < headers.length; i++) obj[headers[i]] = fields[i];
    rows.push(obj);
  }
  return { headers: headers || [], rows };
}

// Lecture ligne par ligne pour stop_times.txt (trop gros pour tout charger)
async function readStopTimesForTrips(filepath, tripIds) {
  const result = new Map(); // trip_id → [{stop_id, arrival_time, departure_time, stop_sequence}]
  if (!fs.existsSync(filepath)) return result;
  const rl = readline.createInterface({ input: fs.createReadStream(filepath), crlfDelay: Infinity });
  let headers = null;
  let count = 0;
  for await (const line of rl) {
    if (!headers) { headers = parseCsvLine(line); continue; }
    const fields = parseCsvLine(line);
    if (fields.length < headers.length) continue;
    const tripId = fields[headers.indexOf("trip_id")];
    if (!tripIds.has(tripId)) continue;
    const obj = {};
    for (let i = 0; i < headers.length; i++) obj[headers[i]] = fields[i];
    if (!result.has(tripId)) result.set(tripId, []);
    result.get(tripId).push(obj);
    count++;
  }
  console.log(`  stop_times: ${count} arrêts lus pour ${result.size} trains`);
  return result;
}

function todayStr() {
  // Format YYYYMMDD en heure de Paris
  const d = new Date();
  const paris = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return paris.replace(/-/g, "");
}

function dayOfWeek(dateStr) {
  const y = parseInt(dateStr.slice(0, 4));
  const m = parseInt(dateStr.slice(4, 6)) - 1;
  const d = parseInt(dateStr.slice(6, 8));
  return new Date(y, m, d).getDay(); // 0=Sunday
}

const DOW_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function getActiveServiceIds(calendar, calendarDates, dateStr) {
  const active = new Set();
  const dow = DOW_NAMES[dayOfWeek(dateStr)];

  // calendar.txt: check date range + day of week
  for (const row of calendar) {
    if (dateStr >= row.start_date && dateStr <= row.end_date && row[dow] === "1") {
      active.add(row.service_id);
    }
  }

  // calendar_dates.txt: exceptions
  for (const row of calendarDates) {
    if (row.date !== dateStr) continue;
    if (row.exception_type === "1") active.add(row.service_id);
    if (row.exception_type === "2") active.delete(row.service_id);
  }

  return active;
}

function timeToHHMM(gtfsTime) {
  if (!gtfsTime) return "00:00";
  const parts = gtfsTime.split(":");
  let hh = parseInt(parts[0]) || 0;
  const mm = parts[1] || "00";
  if (hh >= 24) hh -= 24; // GTFS allows 25:30 for next-day
  return String(hh).padStart(2, "0") + ":" + mm;
}

// ── Trouver l'URL GTFS ──────────────────────────────────────────────

async function findGtfsUrl() {
  console.log("Recherche de l'URL GTFS sur transport.data.gouv.fr...");

  // Essayer l'API transport.data.gouv.fr
  const datasetSlugs = [
    "horaires-des-trains-grandes-lignes",
    "horaires-des-lignes-ferroviaires-de-france",
  ];

  for (const slug of datasetSlugs) {
    try {
      const res = await fetch(`https://transport.data.gouv.fr/api/datasets/${slug}`);
      if (res.status === 200) {
        const data = JSON.parse(res.body.toString());
        const resources = data.resources || [];
        for (const r of resources) {
          if (r.format === "GTFS" && r.url) {
            console.log(`  Trouvé: ${r.title || r.url}`);
            return r.url;
          }
        }
      }
    } catch (e) {
      // skip
    }
  }

  // Fallback: URLs connues
  const fallbacks = [
    "https://eu.ftp.opendatasoft.com/sncf/plandata/Export_OpenData_SNCF_GTFS_NewTripId.zip",
    "https://eu.ftp.opendatasoft.com/sncf/gtfs/export_gtfs_voyages.zip",
  ];

  for (const url of fallbacks) {
    try {
      const res = await fetch(url);
      if (res.status === 200 && res.body.length > 10000) {
        console.log(`  Fallback trouvé: ${url} (${(res.body.length / 1024 / 1024).toFixed(1)} MB)`);
        return url;
      }
    } catch (e) {
      // skip
    }
  }

  return null;
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const date = todayStr();
  console.log(`\n🚄 Refresh planning SNCF pour le ${date.slice(6,8)}/${date.slice(4,6)}/${date.slice(0,4)}\n`);

  // 1. Trouver l'URL
  let gtfsUrl = process.argv[2] || null;
  if (!gtfsUrl) {
    gtfsUrl = await findGtfsUrl();
    if (!gtfsUrl) {
      console.error("❌ Impossible de trouver l'URL GTFS.");
      console.error("   Passe l'URL en argument: node scripts/refresh-schedule.js <URL>");
      console.error("   Cherche sur https://transport.data.gouv.fr le dataset SNCF GTFS.");
      process.exit(1);
    }
  }
  console.log(`URL GTFS: ${gtfsUrl}\n`);

  // 2. Télécharger
  const tmpDir = fs.mkdtempSync("/tmp/gtfs-railpulse-");
  const zipPath = path.join(tmpDir, "gtfs.zip");
  console.log("Téléchargement...");
  const dlStatus = await downloadFile(gtfsUrl, zipPath);
  const zipSize = fs.statSync(zipPath).size;
  console.log(`  ${(zipSize / 1024 / 1024).toFixed(1)} MB téléchargés (HTTP ${dlStatus})\n`);

  if (zipSize < 10000) {
    console.error("❌ Fichier trop petit, probablement une erreur.");
    fs.rmSync(tmpDir, { recursive: true });
    process.exit(1);
  }

  // 3. Extraire
  console.log("Extraction...");
  const extractDir = path.join(tmpDir, "gtfs");
  fs.mkdirSync(extractDir);
  spawnSync("unzip", ["-o", "-q", zipPath, "-d", extractDir], { stdio: "inherit" });

  // Chercher le répertoire contenant les fichiers GTFS (peut être dans un sous-dossier)
  let gtfsDir = extractDir;
  if (!fs.existsSync(path.join(gtfsDir, "trips.txt"))) {
    const subdirs = fs.readdirSync(extractDir).filter(f => fs.statSync(path.join(extractDir, f)).isDirectory());
    for (const sub of subdirs) {
      if (fs.existsSync(path.join(extractDir, sub, "trips.txt"))) {
        gtfsDir = path.join(extractDir, sub);
        break;
      }
    }
  }

  if (!fs.existsSync(path.join(gtfsDir, "trips.txt"))) {
    console.error("❌ trips.txt non trouvé dans le zip.");
    fs.rmSync(tmpDir, { recursive: true });
    process.exit(1);
  }
  console.log(`  Fichiers GTFS dans: ${gtfsDir}\n`);

  // 4. Lire calendar + calendar_dates
  console.log("Lecture du calendrier...");
  const { rows: calendar } = await readCsvFile(path.join(gtfsDir, "calendar.txt"));
  const { rows: calendarDates } = await readCsvFile(path.join(gtfsDir, "calendar_dates.txt"));
  const activeServiceIds = getActiveServiceIds(calendar, calendarDates, date);
  console.log(`  ${activeServiceIds.size} services actifs aujourd'hui\n`);

  if (activeServiceIds.size === 0) {
    console.error("❌ Aucun service actif pour cette date. Le GTFS est peut-être périmé.");
    fs.rmSync(tmpDir, { recursive: true });
    process.exit(1);
  }

  // 5. Lire routes
  console.log("Lecture des routes...");
  const { rows: routesRaw } = await readCsvFile(path.join(gtfsDir, "routes.txt"));
  const routesMap = new Map();
  for (const r of routesRaw) routesMap.set(r.route_id, r);
  console.log(`  ${routesMap.size} routes\n`);

  // 6. Lire trips → filtrer par service actif
  console.log("Lecture des trains...");
  const { rows: tripsRaw } = await readCsvFile(path.join(gtfsDir, "trips.txt"));
  const activeTrips = tripsRaw.filter(t => activeServiceIds.has(t.service_id));
  console.log(`  ${tripsRaw.length} trips total → ${activeTrips.length} actifs aujourd'hui\n`);

  const tripIds = new Set(activeTrips.map(t => t.trip_id));

  // 7. Lire stops + construire un index par code UIC
  console.log("Lecture des gares...");
  const { rows: stopsRaw } = await readCsvFile(path.join(gtfsDir, "stops.txt"));
  const stopsMap = new Map();
  const uicMap = new Map(); // code UIC 8 chiffres → { name, lat, lng }
  for (const s of stopsRaw) {
    const info = {
      name: s.stop_name,
      lat: parseFloat(s.stop_lat) || 0,
      lng: parseFloat(s.stop_lon) || 0,
    };
    stopsMap.set(s.stop_id, info);
    // Extraire le code UIC (8 chiffres commençant par 87) depuis le stop_id
    const uicMatch = s.stop_id.match(/(8[0-9]{7})/);
    if (uicMatch && info.lat && info.lng && !uicMap.has(uicMatch[1])) {
      uicMap.set(uicMatch[1], info);
    }
  }
  console.log(`  ${stopsMap.size} gares, ${uicMap.size} codes UIC\n`);

  // 8. Lire stop_times (streaming, filtré)
  console.log("Lecture des horaires (peut prendre un moment)...");
  const stopTimesMap = await readStopTimesForTrips(path.join(gtfsDir, "stop_times.txt"), tripIds);
  console.log();

  // 9. Construire le planning
  console.log("Construction du planning...");

  // Debug: afficher les champs des 5 premiers trips
  console.log("  Exemple de trips:");
  for (let i = 0; i < Math.min(5, activeTrips.length); i++) {
    const t = activeTrips[i];
    const r = routesMap.get(t.route_id) || {};
    console.log(`    trip_id=${t.trip_id} short_name=${t.trip_short_name||"(vide)"} headsign=${t.trip_headsign||"(vide)"} route_short=${r.route_short_name||"(vide)"} route_long=${r.route_long_name||"(vide)"}`);
  }
  // Debug: afficher les premiers stop_ids
  const firstTripStops = stopTimesMap.get(activeTrips[0]?.trip_id) || [];
  if (firstTripStops.length > 0) {
    console.log(`  Exemple stop_ids: ${firstTripStops.slice(0, 3).map(s => s.stop_id).join(", ")}`);
    const sid0 = firstTripStops[0].stop_id;
    console.log(`  stopsMap.has("${sid0}") = ${stopsMap.has(sid0)}`);
    // Chercher un match partiel
    for (const [k] of stopsMap) { if (k.includes(sid0) || sid0.includes(k)) { console.log(`    match partiel: stopsMap key="${k}"`); break; } }
  }
  console.log();

  const schedule = [];
  const seenIds = new Set();

  for (const trip of activeTrips) {
    const route = routesMap.get(trip.route_id) || {};
    const trainNumber = trip.trip_short_name || trip.trip_headsign || "";
    // Utiliser trip_id comme identifiant unique si pas de numéro de train
    const dedupKey = trainNumber || trip.trip_id;
    if (seenIds.has(dedupKey)) continue;

    const rawStops = stopTimesMap.get(trip.trip_id) || [];
    if (rawStops.length < 2) continue;

    // Trier par stop_sequence
    rawStops.sort((a, b) => (parseInt(a.stop_sequence) || 0) - (parseInt(b.stop_sequence) || 0));

    // Résoudre les gares
    const resolvedStops = [];
    for (const st of rawStops) {
      // 1. Essayer le stop_id exact
      let stInfo = stopsMap.get(st.stop_id);
      // 2. Sinon, extraire le code UIC et chercher dans l'index
      if (!stInfo) {
        const uicMatch = st.stop_id.match(/(8[0-9]{7})/);
        if (uicMatch) stInfo = uicMap.get(uicMatch[1]);
      }
      // 3. Dernier recours: StopArea:OCE + UIC
      if (!stInfo) {
        const uicMatch = st.stop_id.match(/(8[0-9]{7})/);
        if (uicMatch) stInfo = stopsMap.get(`StopArea:OCE${uicMatch[1]}`);
      }
      if (!stInfo || !stInfo.lat || !stInfo.lng) continue;

      const depTime = timeToHHMM(st.departure_time || st.arrival_time);
      const arrTime = st.arrival_time ? timeToHHMM(st.arrival_time) : depTime;
      resolvedStops.push({
        name: stInfo.name,
        lat: stInfo.lat,
        lng: stInfo.lng,
        time: depTime,
        arr: arrTime !== depTime ? arrTime : undefined, // arrival time si différent du départ
      });
    }

    if (resolvedStops.length < 2) continue;

    // Déterminer le type en combinant route_short_name, route_long_name et trip_id
    const allText = `${route.route_short_name || ""} ${route.route_long_name || ""} ${trip.trip_id || ""}`.toUpperCase();
    let prefix;
    if (allText.includes("OUIGO")) prefix = "OUIGO";
    else if (allText.includes("INOUI") || allText.includes("TGV")) prefix = "TGV";
    else if (/\bIC\b/.test(allText) || allText.includes("INTERCIT")) prefix = "IC";
    else if (trainNumber.length === 4 && !allText.includes("TER") && !allText.includes("NAV")) prefix = "TGV";
    else prefix = "TER";

    seenIds.add(dedupKey);
    schedule.push({
      id: `${prefix}-${trainNumber}`,
      number: trainNumber,
      type: prefix,
      origin: resolvedStops[0].name,
      destination: resolvedStops[resolvedStops.length - 1].name,
      stops: resolvedStops,
    });
  }

  console.log(`  ${schedule.length} trains dans le planning\n`);

  // 10. Sauvegarder en local
  const outputPath = path.join(tmpDir, "schedule.json");
  fs.writeFileSync(outputPath, JSON.stringify(schedule));
  const jsonSize = fs.statSync(outputPath).size;
  console.log(`  JSON: ${(jsonSize / 1024 / 1024).toFixed(2)} MB\n`);

  // KV value limit = 25MB, should be fine
  if (jsonSize > 24 * 1024 * 1024) {
    console.error("❌ Planning trop gros pour le KV (>24MB). Réduction nécessaire.");
    fs.rmSync(tmpDir, { recursive: true });
    process.exit(1);
  }

  // 11. Pousser dans Cloudflare KV via wrangler
  console.log("Upload vers Cloudflare KV...");
  // En CI (GitHub Actions) wrangler est global, en local on utilise npx depuis le dossier worker
  const isCI = process.env.CI || process.env.CLOUDFLARE_API_TOKEN;
  const wranglerCmd = isCI ? "wrangler" : "npx wrangler";
  const wranglerOpts = isCI ? { stdio: "inherit", env: { ...process.env } } : { cwd: WORKER_DIR, stdio: "inherit" };
  // Utiliser l'API REST Cloudflare directement (plus fiable que wrangler CLI en CI)
  const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfApiToken = process.env.CLOUDFLARE_API_TOKEN;

  if (isCI && cfAccountId && cfApiToken) {
    // Upload via API REST
    const https = require("https");
    const kvPut = (key, value) => new Promise((resolve, reject) => {
      // Si la valeur est déjà une string, l'envoyer telle quelle (pas de double JSON.stringify)
      const body = typeof value === "string" ? value : JSON.stringify(value);
      const contentType = typeof value === "string" ? "text/plain" : "application/json";
      const req = https.request({
        hostname: "api.cloudflare.com",
        path: `/client/v4/accounts/${cfAccountId}/storage/kv/namespaces/${KV_NAMESPACE_ID}/values/${encodeURIComponent(key)}`,
        method: "PUT",
        headers: {
          "Authorization": `Bearer ${cfApiToken}`,
          "Content-Type": contentType,
          "Content-Length": Buffer.byteLength(body),
        },
      }, (res) => {
        let data = "";
        res.on("data", c => data += c);
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
          else reject(new Error(`KV PUT ${key}: HTTP ${res.statusCode} - ${data}`));
        });
      });
      req.on("error", reject);
      req.write(body);
      req.end();
    });

    try {
      const scheduleData = fs.readFileSync(outputPath, "utf-8");
      console.log(`  Upload static_schedule_v1 (${(Buffer.byteLength(scheduleData) / 1024 / 1024).toFixed(2)} MB)...`);
      await kvPut("static_schedule_v1", scheduleData);
      console.log("  Upload static_schedule_refreshed_at...");
      await kvPut("static_schedule_refreshed_at", String(Math.floor(Date.now() / 1000)));
      console.log("  Upload static_schedule_source...");
      await kvPut("static_schedule_source", String(Math.floor(Date.now() / 1000)));
      console.log("\n✅ Planning uploadé avec succès via API !");
    } catch (e) {
      console.error("\n❌ Erreur API Cloudflare:", e.message);
      process.exit(1);
    }
  } else {
    // Local: utiliser wrangler CLI
    try {
      execSync(
        `${wranglerCmd} kv key put --namespace-id="${KV_NAMESPACE_ID}" "static_schedule_v1" --path="${outputPath}"`,
        wranglerOpts
      );
      execSync(
        `${wranglerCmd} kv key put --namespace-id="${KV_NAMESPACE_ID}" "static_schedule_refreshed_at" "${Math.floor(Date.now() / 1000)}"`,
        wranglerOpts
      );
      execSync(
        `${wranglerCmd} kv key put --namespace-id="${KV_NAMESPACE_ID}" "static_schedule_source" "${Math.floor(Date.now() / 1000)}"`,
        wranglerOpts
      );
      console.log("\n✅ Planning uploadé avec succès !");
    } catch (e) {
      console.error("\n❌ Erreur wrangler:", e.message);
      console.log(`\n📁 Le fichier JSON est ici: ${outputPath}`);
      console.log("   Tu peux l'uploader manuellement avec:");
      console.log(`   cd worker && npx wrangler kv key put --namespace-id="${KV_NAMESPACE_ID}" "static_schedule_v1" --path="${outputPath}"`);
    }
  }

  // Nettoyage
  console.log("\nNettoyage...");
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("Done.\n");
}

main().catch(e => {
  console.error("Erreur:", e);
  process.exit(1);
});

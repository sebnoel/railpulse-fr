
function b64url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem) {
  const clean = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

let cachedApnsJwt = null;
let cachedApnsJwtTs = 0;

async function getApnsJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedApnsJwt && (now - cachedApnsJwtTs) < 2400) return cachedApnsJwt;
  const header = b64url(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID }));
  const claims = b64url(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: now }));
  const data = new TextEncoder().encode(header + "." + claims);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(env.APNS_PRIVATE_KEY),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data);
  cachedApnsJwt = header + "." + claims + "." + b64url(sig);
  cachedApnsJwtTs = now;
  return cachedApnsJwt;
}

async function sendApnsPush(env, deviceToken_, title, body, _isSandbox = false) {
  const deviceToken = (deviceToken_ || "").replace(/[\s<>]/g, "").toLowerCase();
  // Toujours production — l'app est sur l'App Store
  const isSandbox = false;
  if (!env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_PRIVATE_KEY || !env.APNS_BUNDLE_ID) {
    return { ok: false, reason: "APNs secrets missing", present: { KEY_ID: Boolean(env.APNS_KEY_ID), TEAM_ID: Boolean(env.APNS_TEAM_ID), PRIVATE_KEY: Boolean(env.APNS_PRIVATE_KEY), BUNDLE_ID: Boolean(env.APNS_BUNDLE_ID) } };
  }
  const jwt = await getApnsJwt(env);
  const host = isSandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
  const res = await fetch(host + "/3/device/" + deviceToken, {
    method: "POST",
    headers: {
      "authorization": "bearer " + jwt,
      "apns-topic": env.APNS_BUNDLE_ID,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json"
    },
    body: JSON.stringify({
      aps: {
        alert: { title, body },
        sound: "default"
      }
    })
  });
  const txt = res.ok ? "" : await res.text(); return { ok: res.ok, status: res.status, reason: txt };
}

import GtfsRealtimeBindings from "gtfs-realtime-bindings";

const TRIP_FEED = "https://proxy.transport.data.gouv.fr/resource/sncf-gtfs-rt-trip-updates";

function getParisDayStartUtcSec(nowSec) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const [y, m, d] = fmt.format(new Date(nowSec * 1000)).split("-").map(Number);
  const utcGuess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Paris",
    timeZoneName: "shortOffset"
  }).formatToParts(new Date(utcGuess));
  const tzVal = offsetParts.find(x => x.type === "timeZoneName")?.value || "GMT+1";
  const match = tzVal.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const sign = match && match[1] === "-" ? -1 : 1;
  const hours = match ? Number(match[2]) : 1;
  const mins = match && match[3] ? Number(match[3]) : 0;
  const offsetSec = sign * (hours * 3600 + mins * 60);
  return Math.floor((utcGuess - offsetSec * 1000) / 1000);
}
const ALERT_FEED = "https://proxy.transport.data.gouv.fr/resource/sncf-gtfs-rt-service-alerts";

let memCacheJson = null;
let memCacheTs = 0;
let memStationsObj = null;
let memStaticSchedule = null;
let memStaticScheduleTs = 0;
const STATIC_SCHEDULE_TTL_SEC = 900;

function extractUic(stopId) {
  if (!stopId) return null;
  const idx = stopId.indexOf("87");
  return (idx !== -1 && idx + 8 <= stopId.length) ? stopId.slice(idx, idx + 8) : null;
}

function fastParisTime(tsSec) {
  if (!tsSec) return "--:--";
  const d = new Date((tsSec + 3600) * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Content-Type": "application/json"
    };

    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    const url = new URL(request.url);
    if (request.method === "POST" && url.searchParams.get("push") === "register") {
      const body = await request.json();
      const { deviceToken, trainNumber, trainId, isSandbox } = body || {};
      if (!deviceToken || !trainNumber) {
        return new Response(JSON.stringify({ status: "error", message: "deviceToken et trainNumber requis" }), { status: 400, headers: corsHeaders });
      }
      const raw = await env.RAILPULSE_KV.get("push_subs_v1");
      const subs = raw ? JSON.parse(raw) : [];
      const filtered = subs.filter(s => !(s.deviceToken === deviceToken));
      filtered.push({
        deviceToken,
        trainNumber: String(trainNumber),
        trainId: trainId || ("TGV-" + trainNumber),
        isSandbox: Boolean(isSandbox),
        lastDelayMin: null,
        lastAlert: "",
        updatedAt: Math.floor(Date.now() / 1000)
      });
      await env.RAILPULSE_KV.put("push_subs_v1", JSON.stringify(filtered));
      return new Response(JSON.stringify({ status: "ok", count: filtered.length }), { headers: corsHeaders });
    }

    if (request.method === "POST" && url.searchParams.get("push") === "test") {
      const body = await request.json();
      const { deviceToken, isSandbox } = body || {};
      if (!deviceToken) {
        return new Response(JSON.stringify({ status: "error", message: "deviceToken manquant" }), { status: 400, headers: corsHeaders });
      }
      // Nettoyer le token (retirer espaces, < > éventuels)
      const cleanToken = deviceToken.replace(/[\s<>]/g, "").toLowerCase();
      console.log("[PUSH TEST] token length:", cleanToken.length, "first8:", cleanToken.slice(0, 8), "isSandbox:", isSandbox, "bundleId:", env.APNS_BUNDLE_ID);
      const res = await sendApnsPush(
        env,
        cleanToken,
        "RailPulse FR · Test réussi",
        "Les notifications push fonctionnent bien sur ton iPhone !",
        Boolean(isSandbox)
      );
      return new Response(JSON.stringify({ status: res.ok ? "ok" : "error", apns: res, debug: { tokenLen: cleanToken.length, bundleId: env.APNS_BUNDLE_ID, host: isSandbox ? "sandbox" : "production" } }), { status: res.ok ? 200 : 502, headers: corsHeaders });
    }

    if (request.method === "POST" && url.searchParams.get("push") === "unregister") {
      const body = await request.json();
      const { deviceToken } = body || {};
      const raw = await env.RAILPULSE_KV.get("push_subs_v1");
      const subs = raw ? JSON.parse(raw) : [];
      const filtered = subs.filter(s => s.deviceToken !== deviceToken);
      await env.RAILPULSE_KV.put("push_subs_v1", JSON.stringify(filtered));
      return new Response(JSON.stringify({ status: "ok", count: filtered.length }), { headers: corsHeaders });
    }

    if (url.searchParams.get("catalog") === "1") {
      if (!memStationsObj && env.RAILPULSE_KV) {
        const rawSt = await env.RAILPULSE_KV.get("stations_map_v1");
        memStationsObj = rawSt ? JSON.parse(rawSt) : {};
      }
      if (env.RAILPULSE_KV && (!memStaticSchedule || (Math.floor(Date.now() / 1000) - memStaticScheduleTs) > STATIC_SCHEDULE_TTL_SEC)) {
        const rawSch = await env.RAILPULSE_KV.get("static_schedule_v1");
        memStaticSchedule = rawSch ? JSON.parse(rawSch) : [];
        memStaticScheduleTs = Math.floor(Date.now() / 1000);
      }
      const stationsArr = Object.values(memStationsObj || {}).map(s => ({ n: s.name, lat: s.lat, lng: s.lng }));
      return new Response(JSON.stringify({
        status: "ok",
        stations: stationsArr,
        schedule: memStaticSchedule || []
      }), { headers: corsHeaders });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (memCacheJson && (nowSec - memCacheTs) < 45) {
      return new Response(memCacheJson, { headers: corsHeaders });
    }

    const cache = caches.default;
    const cacheKey = new Request("https://railpulse-internal-cache/v2/live.json");
    const cachedResp = await cache.match(cacheKey);
    if (cachedResp) {
      const bodyText = await cachedResp.text();
      memCacheJson = bodyText;
      memCacheTs = nowSec;
      return new Response(bodyText, { headers: corsHeaders });
    }

    try {
      const [stationsObjRaw, tripRes, alertRes] = await Promise.all([
        (!memStationsObj && env.RAILPULSE_KV) ? env.RAILPULSE_KV.get("stations_map_v1") : null,
        fetch(TRIP_FEED, { cf: { cacheTtl: 45, cacheEverything: true } }),
        fetch(ALERT_FEED, { cf: { cacheTtl: 60, cacheEverything: true } }).catch(() => null)
      ]);

      if (!tripRes.ok) {
        if (memCacheJson) return new Response(memCacheJson, { headers: corsHeaders });
        throw new Error(`Flux SNCF HTTP ${tripRes.status}`);
      }

      if (!memStationsObj) { memStationsObj = stationsObjRaw ? JSON.parse(stationsObjRaw) : {}; }
      const stationsObj = memStationsObj;
      stationsObj["87391003"] = stationsObj["87391003"] || { name: "Paris-Montparnasse", lat: 48.8412, lng: 2.3205 };
      stationsObj["87391102"] = stationsObj["87391102"] || { name: "Paris-Montparnasse", lat: 48.8385, lng: 2.3168 };
      stationsObj["87471003"] = stationsObj["87471003"] || { name: "Rennes", lat: 48.1035, lng: -1.6722 };
      stationsObj["87478107"] = stationsObj["87478107"] || { name: "St-Malo", lat: 48.6467, lng: -2.0044 };

      const tripBuf = await tripRes.arrayBuffer();
      const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(tripBuf));

      const tripAlerts = new Map();
      if (alertRes && alertRes.ok) {
        const alertBuf = await alertRes.arrayBuffer();
        const alertFeed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(alertBuf));
        for (let i = 0; i < alertFeed.entity.length; i++) {
          const alert = alertFeed.entity[i].alert;
          if (!alert) continue;
          const msg = (alert.headerText?.translation?.[0]?.text || "").trim();
          if (!msg) continue;
          const entities = alert.informedEntity || [];
          for (let j = 0; j < entities.length; j++) {
            if (entities[j].trip?.tripId) tripAlerts.set(entities[j].trip.tripId, msg);
          }
        }
      }

      const seenTrips = new Set();
      const liveTrains = [];
      let totalActuallyRunning = 0;

      for (let i = 0; i < feed.entity.length; i++) {
        const tu = feed.entity[i].tripUpdate;
        if (!tu || !tu.stopTimeUpdate || tu.stopTimeUpdate.length < 2) continue;

        const rawTripId = tu.trip?.tripId || "";
        const numMatch = rawTripId.match(/(\d{4,6})/);
        const trainNumber = numMatch ? numMatch[1] : "";
        if (!trainNumber || seenTrips.has(trainNumber)) continue;
        if (trainNumber.length === 6 && (trainNumber[0] === "1" || trainNumber[0] === "2")) continue;

        const rawStops = tu.stopTimeUpdate;
        const startTs = Number(rawStops[0].departure?.time || rawStops[0].arrival?.time || 0);
        const endTs = Number(rawStops[rawStops.length - 1].arrival?.time || rawStops[rawStops.length - 1].departure?.time || 0);
        if (!startTs || !endTs || nowSec > endTs + 300) continue;

        const isRunning = nowSec >= startTs && nowSec <= endTs;
        if (isRunning) totalActuallyRunning++;

        const isTGV = rawTripId.includes("TGV") || rawTripId.includes("INOUI") || rawTripId.includes("OUIGO") || (trainNumber.length === 4 && !rawTripId.includes("TER"));
        // Fin de la journée ferroviaire : 04h00 heure de Paris le lendemain
        const parisNow = new Date((nowSec + 3600) * 1000);
        const endOfServiceDay = Math.floor(Date.UTC(parisNow.getUTCFullYear(), parisNow.getUTCMonth(), parisNow.getUTCDate() + 1, 3, 0, 0) / 1000); // 03:00 UTC = 04:00 CET
        if (!isRunning && startTs > endOfServiceDay) continue;
        if (liveTrains.length >= 1500) break;

        const resolvedStops = [];
        for (let j = 0; j < rawStops.length; j++) {
          const st = rawStops[j];
          const uic = extractUic(st.stopId);
          const stInfo = uic ? stationsObj[uic] : null;
          if (!stInfo) continue;

          const ts = Number(st.arrival?.time || st.departure?.time || 0);
          const depTs = Number(st.departure?.time || st.arrival?.time || 0);
          const delaySec = Number(st.arrival?.delay || st.departure?.delay || 0);
          resolvedStops.push({
            name: stInfo.name,
            lat: stInfo.lat,
            lng: stInfo.lng,
            time: fastParisTime(ts),
            ts,
            depTs,
            delayMin: delaySec > 60 ? Math.round(delaySec / 60) : 0,
            passed: ts < nowSec
          });
        }

        if (resolvedStops.length < 2) continue;

        let nextIdx = resolvedStops.findIndex(s => !s.passed);
        if (nextIdx === -1) nextIdx = resolvedStops.length - 1;
        const prevIdx = nextIdx > 0 ? nextIdx - 1 : 0;

        const prevSt = resolvedStops[prevIdx];
        const nextSt = resolvedStops[nextIdx];
        const segProgress = isRunning && nextSt.ts > prevSt.ts
          ? Math.max(0, Math.min(1, (nowSec - prevSt.ts) / (nextSt.ts - prevSt.ts)))
          : 0;

        const prefix = isTGV ? "TGV" : (rawTripId.includes("IC") ? "IC" : "TER");
        seenTrips.add(trainNumber);

        liveTrains.push({
          id: `${prefix}-${trainNumber}`,
          number: trainNumber,
          type: prefix,
          isRunning,
          startTs,
          endTs,
          origin: resolvedStops[0].name,
          destination: resolvedStops[resolvedStops.length - 1].name,
          nextStop: nextSt.name,
          eta: nextSt.time,
          lat: Number((prevSt.lat + (nextSt.lat - prevSt.lat) * segProgress).toFixed(4)),
          lng: Number((prevSt.lng + (nextSt.lng - prevSt.lng) * segProgress).toFixed(4)),
          bearing: 0,
          delayMin: nextSt.delayMin,
          officialAlert: tripAlerts.get(rawTripId) || null,
          stops: resolvedStops
        });
      }

      if (env.RAILPULSE_KV && (!memStaticSchedule || (Math.floor(Date.now() / 1000) - memStaticScheduleTs) > STATIC_SCHEDULE_TTL_SEC)) {
        const rawSch = await env.RAILPULSE_KV.get("static_schedule_v1");
        memStaticSchedule = rawSch ? JSON.parse(rawSch) : [];
        memStaticScheduleTs = Math.floor(Date.now() / 1000);
      }
      // Construire un index nom→coords depuis le KV stations pour re-résoudre les stops statiques
      const _nameToCoords = new Map();
      for (const [_uic, _si] of Object.entries(stationsObj)) {
        if (_si.name && _si.lat && _si.lng) {
          const _nk = _si.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, " ").replace(/\s+/g, " ").trim();
          if (!_nameToCoords.has(_nk)) _nameToCoords.set(_nk, { lat: _si.lat, lng: _si.lng });
        }
      }
      const dayStartUtc = getParisDayStartUtcSec(nowSec);
      for (const st of (memStaticSchedule || [])) {
        if (seenTrips.has(st.number)) continue;
        const stopsWithTs = (st.stops || []).map(s => {
          // Re-résoudre les coordonnées manquantes depuis le KV stations
          let lat = s.lat, lng = s.lng;
          if (!lat || !lng) {
            const _nk = (s.name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, " ").replace(/\s+/g, " ").trim();
            const _resolved = _nameToCoords.get(_nk);
            if (_resolved) { lat = _resolved.lat; lng = _resolved.lng; }
          }
          if (!lat || !lng) return null;
          const [hh, mm] = (s.time || "00:00").split(":").map(Number);
          const ts = dayStartUtc + (hh * 3600) + (mm * 60);
          return { ...s, lat, lng, ts, depTs: ts, delayMin: 0, passed: ts < nowSec };
        }).filter(Boolean);
        if (stopsWithTs.length < 2) continue;
        const endTs = stopsWithTs[stopsWithTs.length - 1].ts;
        if (nowSec > endTs + 300 || stopsWithTs[0].ts > dayStartUtc + 86400 + 7200) continue;
        liveTrains.push({
          ...st,
          isRunning: false,
          startTs: stopsWithTs[0].ts,
          endTs,
          nextStop: stopsWithTs[0].name,
          eta: stopsWithTs[0].time,
          lat: stopsWithTs[0].lat,
          lng: stopsWithTs[0].lng,
          bearing: 0,
          delayMin: 0,
          officialAlert: null,
          stops: stopsWithTs
        });
      }

      const payload = JSON.stringify({
        status: "ok",
        timestamp: nowSec,
        activeTrainsReturned: totalActuallyRunning,
        trains: liveTrains
      });

      memCacheJson = payload;
      memCacheTs = nowSec;

      ctx.waitUntil(
        cache.put(cacheKey, new Response(payload, {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=45" }
        }))
      );

      return new Response(payload, { headers: corsHeaders });
    } catch (error) {
      if (memCacheJson) return new Response(memCacheJson, { headers: corsHeaders });
      return new Response(JSON.stringify({ status: "error", message: error.message }), {
        status: 500,
        headers: corsHeaders
      });
    }
  }

  ,
  async scheduled(event, env, ctx) {
    if (!env.RAILPULSE_KV) return;

    // ── 1. Refresh du planning statique (toutes les 3h, sauf si GTFS statique déjà présent) ──
    const nowSec = Math.floor(Date.now() / 1000);
    const lastRefreshRaw = await env.RAILPULSE_KV.get("static_schedule_refreshed_at");
    const lastRefresh = lastRefreshRaw ? Number(lastRefreshRaw) : 0;
    const SCHEDULE_REFRESH_INTERVAL = 10800; // 3h

    // Si le GitHub Action a déjà poussé un schedule GTFS statique aujourd'hui, on ne l'écrase pas
    const gtfsStaticMarker = await env.RAILPULSE_KV.get("static_schedule_source");
    const dayStartUtcCron = getParisDayStartUtcSec(nowSec);
    const skipRtRefresh = gtfsStaticMarker && Number(gtfsStaticMarker) >= dayStartUtcCron;

    if (!skipRtRefresh && nowSec - lastRefresh >= SCHEDULE_REFRESH_INTERVAL) {
      try {
        // Charger les stations
        const rawSt = await env.RAILPULSE_KV.get("stations_map_v1");
        const stationsObj = rawSt ? JSON.parse(rawSt) : {};
        stationsObj["87391003"] = stationsObj["87391003"] || { name: "Paris-Montparnasse", lat: 48.8412, lng: 2.3205 };
        stationsObj["87391102"] = stationsObj["87391102"] || { name: "Paris-Montparnasse", lat: 48.8385, lng: 2.3168 };
        stationsObj["87471003"] = stationsObj["87471003"] || { name: "Rennes", lat: 48.1035, lng: -1.6722 };
        stationsObj["87478107"] = stationsObj["87478107"] || { name: "St-Malo", lat: 48.6467, lng: -2.0044 };

        // Télécharger le flux GTFS-RT complet
        const tripRes = await fetch(TRIP_FEED, { cf: { cacheTtl: 0 } });
        if (tripRes.ok) {
          const tripBuf = await tripRes.arrayBuffer();
          const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(tripBuf));

          const seenNumbers = new Set();
          const schedule = [];
          const dayStartUtc = getParisDayStartUtcSec(nowSec);

          for (let i = 0; i < feed.entity.length; i++) {
            const tu = feed.entity[i].tripUpdate;
            if (!tu || !tu.stopTimeUpdate || tu.stopTimeUpdate.length < 2) continue;

            const rawTripId = tu.trip?.tripId || "";
            const numMatch = rawTripId.match(/(\d{4,6})/);
            const trainNumber = numMatch ? numMatch[1] : "";
            if (!trainNumber || seenNumbers.has(trainNumber)) continue;
            if (trainNumber.length === 6 && (trainNumber[0] === "1" || trainNumber[0] === "2")) continue;

            const rawStops = tu.stopTimeUpdate;
            const startTs = Number(rawStops[0].departure?.time || rawStops[0].arrival?.time || 0);
            const endTs = Number(rawStops[rawStops.length - 1].arrival?.time || rawStops[rawStops.length - 1].departure?.time || 0);
            if (!startTs || !endTs) continue;
            // Garder les trains de la journée (jusqu’à 4h demain)
            const endOfServiceDay = dayStartUtc + 86400 + 14400; // +28h
            if (endTs < dayStartUtc || startTs > endOfServiceDay) continue;

            const isTGV = rawTripId.includes("TGV") || rawTripId.includes("INOUI") || rawTripId.includes("OUIGO") || (trainNumber.length === 4 && !rawTripId.includes("TER"));
            const prefix = isTGV ? "TGV" : (rawTripId.includes("IC") ? "IC" : "TER");

            const resolvedStops = [];
            for (let j = 0; j < rawStops.length; j++) {
              const st = rawStops[j];
              const uic = extractUic(st.stopId);
              const stInfo = uic ? stationsObj[uic] : null;
              if (!stInfo || !stInfo.lat || !stInfo.lng) continue;
              const ts = Number(st.arrival?.time || st.departure?.time || 0);
              resolvedStops.push({
                name: stInfo.name,
                lat: stInfo.lat,
                lng: stInfo.lng,
                time: fastParisTime(ts)
              });
            }
            if (resolvedStops.length < 2) continue;

            seenNumbers.add(trainNumber);
            schedule.push({
              id: `${prefix}-${trainNumber}`,
              number: trainNumber,
              type: prefix,
              origin: resolvedStops[0].name,
              destination: resolvedStops[resolvedStops.length - 1].name,
              stops: resolvedStops
            });
          }

          await env.RAILPULSE_KV.put("static_schedule_v1", JSON.stringify(schedule));
          await env.RAILPULSE_KV.put("static_schedule_refreshed_at", String(nowSec));
          console.log("[CRON] Static schedule refreshed:", schedule.length, "trains");
        }
      } catch (e) {
        console.error("[CRON] Schedule refresh error:", e.message);
      }
    }

    // ── 2. Vérification des alertes push ─────────────────────────────
    const raw = await env.RAILPULSE_KV.get("push_subs_v1");
    if (!raw) return;
    const subs = JSON.parse(raw);
    if (!Array.isArray(subs) || subs.length === 0) return;

    const selfRes = await fetch("https://railpulse-worker.sebnoel.workers.dev?nocache=" + Date.now());
    const data = await selfRes.json();
    if (!data || !Array.isArray(data.trains)) return;

    let changed = false;
    for (const sub of subs) {
      const t = data.trains.find(x => x.number === sub.trainNumber || x.id === sub.trainId);
      if (!t) continue;
      const newDelay = t.delayMin || 0;
      const newAlert = t.officialAlert || "";

      if (sub.lastDelayMin === null) {
        sub.lastDelayMin = newDelay;
        sub.lastAlert = newAlert;
        changed = true;
        continue;
      }

      if (newDelay !== sub.lastDelayMin) {
        const title = newDelay > 0 ? ("⚠️ " + t.id + " retardé") : ("✅ " + t.id + " à l’heure");
        const body = newDelay > 0
          ? ("Nouveau retard annoncé : +" + newDelay + " min")
          : "Le train est de nouveau annoncé à l’heure.";
        await sendApnsPush(env, sub.deviceToken, title, body, sub.isSandbox);
        sub.lastDelayMin = newDelay;
        changed = true;
      } else if (newAlert && newAlert !== sub.lastAlert) {
        await sendApnsPush(env, sub.deviceToken, "📢 " + t.id, newAlert, sub.isSandbox);
        sub.lastAlert = newAlert;
        changed = true;
      }
    }
    if (changed) {
      await env.RAILPULSE_KV.put("push_subs_v1", JSON.stringify(subs));
    }
  }

};

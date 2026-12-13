// Weather History and Probability v0.31 (12-Dec-2026, App Conventions §3j): OurAirports lookup (copy of Fly the Route's
// ourairports.js), so the airport search also finds private US fields and airports outside the US, Canada and Mexico.
// Mexican Airstrips for your EFB and Sim — v1.50 (12-Dec-2026): an ICAO (or other coded) airport and its runways, any country.
//
// For the preview-only ICAO mode (map, 3-D view, Fly the approach; no ForeFlight or X-Plane output). AFAC's list holds
// no ICAO airports, so the airport and its runway ends come from OurAirports (public domain, ourairports.com/data; the
// same mirror oa.js already reads). Runway ends there carry latitude, longitude, elevation, true heading and displaced
// threshold where OurAirports has them; for US airports those come largely from FAA data.
// No npm packages (App Conventions §1).
//
// GET /.netlify/functions/apt?q=loreto   (v1.51: name search, see below)
// GET /.netlify/functions/apt?id=MMLT   (ident, ICAO, GPS or IATA code; ident wins, then ICAO, GPS, IATA)
// → { id, found, airport: { ident, icao, iata, name, type, lat, lon, elev_ft, muni, region, country },
//     runways: [ { le, he, len_ft, wid_ft, surface, lighted, closed,
//                  le_lat, le_lon, le_elev_ft, le_hdg, le_disp_ft, he_lat, he_lon, he_elev_ft, he_hdg, he_disp_ft } ] }

const BASE = 'https://davidmegginson.github.io/ourairports-data/';
const UA = 'GeezerGeekPilot-WeatherHistory (+https://weather-history-probability.netlify.app)';
const TTL_MS = 24 * 3600 * 1000;
let cache = { at: 0, apt: null, rwy: null };   // raw CSV text while the function instance stays warm

function parseLine(l) {
  const out = []; let cur = '', q = false;
  for (const ch of l) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function text(name) {
  const res = await fetch(BASE + name, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('OurAirports ' + name + ': HTTP ' + res.status);
  return res.text();
}
async function load() {
  if (cache.apt && Date.now() - cache.at < TTL_MS) return cache;
  const [apt, rwy] = await Promise.all([text('airports.csv'), text('runways.csv')]);
  cache = { at: Date.now(), apt, rwy };
  return cache;
}

// lines of a CSV that contain "<code>" (quoted), with the header row parsed
function linesWith(csv, code) {
  const nl = csv.indexOf('\n'), H = parseLine(csv.slice(0, nl).trim()), out = [], needle = '"' + code + '"';
  let i = csv.indexOf(needle);
  while (i !== -1) {
    const s = csv.lastIndexOf('\n', i) + 1, e = csv.indexOf('\n', i);
    const r = parseLine(csv.slice(s, e === -1 ? undefined : e).trim());
    out.push(Object.fromEntries(H.map((k, j) => [k, r[j]])));
    i = csv.indexOf(needle, e === -1 ? csv.length : e);
  }
  return out;
}
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;

const json = (code, body, cache) => ({
  statusCode: code,
  headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cache ? {
    'Cache-Control': 'public, max-age=3600',
    'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=604800',
    // one rule for every answer from this function: the cache keys on both id and q (12-Dec-2026: with query=id on
    // code answers and query=q on name answers, the edge cache served one search's answer for another, e.g. KSB for KSBA)
    'Netlify-Vary': 'query=id|q',
  } : { 'Cache-Control': 'no-store' }),
  body: JSON.stringify(body),
});

// v1.51: name search — airports with an ICAO code (or a GPS code for large/medium airports) whose name, municipality or
// keywords hold every word, larger airports first, up to 8: GET /.netlify/functions/apt?q=santa barbara
const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
let index = null;   // [{ text, rank, row }] built once per warm instance
function buildIndex(csv) {
  const lines = csv.split('\n'), H = parseLine(lines[0].trim()), ix = k => H.indexOf(k), out = [];
  const RANK = { large_airport: 0, medium_airport: 1, small_airport: 2 };
  for (const l of lines.slice(1)) {
    if (!/_airport"/.test(l)) continue;
    const r = parseLine(l.trim()), type = r[ix('type')];
    if (!(type in RANK)) continue;
    const icao = r[ix('icao_code')], gps = r[ix('gps_code')], local = r[ix('local_code')], ident = r[ix('ident')];
    // v0.4 (Fly the Approach, 12-Dec-2026, Wayne): every airport, not only ICAO ones, so a name finds small fields too
    // (Oceano -> L52). The code shown is the ICAO code, else the local (FAA) code, else the GPS code, else OurAirports' ident.
    out.push({ rank: RANK[type] + (icao ? 0 : 0.5), text: fold([r[ix('name')], r[ix('municipality')], r[ix('keywords')], local, ident].join(' ')),
      row: { ident, icao: icao || local || gps || ident, iata: r[ix('iata_code')], name: r[ix('name')], muni: r[ix('municipality')], country: r[ix('iso_country')],
        lat: +r[ix('latitude_deg')], lon: +r[ix('longitude_deg')], type, elev_ft: +r[ix('elevation_ft')] || 0 } });   // Fly the Route: position for distances and the route
  }
  return out;
}

exports.handler = async (event) => {
  const qs = (event && event.queryStringParameters) || {};
  if (qs.q != null) {
    const words = fold(qs.q).split(/\s+/).filter(w => w.length >= 2).slice(0, 6);
    if (!words.length || fold(qs.q).trim().length < 3) return json(200, { rows: [] }, true);
    try {
      const c = await load();
      if (!index || index.at !== c.at) index = Object.assign(buildIndex(c.apt), { at: c.at });
      const hits = index.filter(x => words.every(w => x.text.includes(w))).sort((a, b) => a.rank - b.rank).slice(0, 8).map(x => x.row);
      return json(200, { rows: hits }, true);
    } catch (e) { return json(502, { error: String(e.message || e) }); }
  }
  const id = String(qs.id || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,8}$/.test(id)) return json(400, { error: 'bad id' });
  try {
    const c = await load();
    const rows = linesWith(c.apt, id).filter(r => !/heliport|balloonport|closed/.test(r.type || ''));
    const a = rows.find(r => r.ident === id) || rows.find(r => r.icao_code === id) || rows.find(r => r.gps_code === id) || rows.find(r => r.iata_code === id);
    if (!a) return json(200, { id, found: false }, true);
    const runways = linesWith(c.rwy, a.ident).filter(r => r.airport_ident === a.ident).map(r => ({
      le: r.le_ident, he: r.he_ident, len_ft: num(r.length_ft), wid_ft: num(r.width_ft), surface: r.surface || '',
      lighted: r.lighted === '1', closed: r.closed === '1',
      le_lat: num(r.le_latitude_deg), le_lon: num(r.le_longitude_deg), le_elev_ft: num(r.le_elevation_ft), le_hdg: num(r.le_heading_degT), le_disp_ft: num(r.le_displaced_threshold_ft),
      he_lat: num(r.he_latitude_deg), he_lon: num(r.he_longitude_deg), he_elev_ft: num(r.he_elevation_ft), he_hdg: num(r.he_heading_degT), he_disp_ft: num(r.he_displaced_threshold_ft),
    }));
    return json(200, { id, found: true, airport: {
      ident: a.ident, icao: a.icao_code || '', iata: a.iata_code || '', local: a.local_code || '', gps: a.gps_code || '', name: a.name, type: a.type,
      lat: num(a.latitude_deg), lon: num(a.longitude_deg), elev_ft: num(a.elevation_ft),
      muni: a.municipality || '', region: a.iso_region || '', country: a.iso_country || '',
    }, runways }, true);
  } catch (e) {
    return json(502, { error: String(e.message || e) });
  }
};

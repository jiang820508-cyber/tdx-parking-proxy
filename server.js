const http = require('http');
const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.TDX_CLIENT_ID;
const CLIENT_SECRET = process.env.TDX_CLIENT_SECRET;
let token = null, tokenExp = 0;
const cache = new Map();
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
const ADMIN_KEY = process.env.REPORT_ADMIN_KEY;
const memoryReports = [];
const rate = new Map();
function clean(v, n=120){ return typeof v==='string' ? v.slice(0,n) : v; }
async function saveReport(r){
  if (SUPABASE_URL && SUPABASE_KEY) {
    const resp = await fetch(SUPABASE_URL.replace(/\/$/,'') + '/rest/v1/parking_reports', {method:'POST', headers:{apikey:SUPABASE_KEY, 'Content-Type':'application/json', Prefer:'return=minimal'}, body:JSON.stringify(r)});
    if(!resp.ok) throw new Error('report db failed '+resp.status);
    return 'db';
  }
  memoryReports.push(r); if(memoryReports.length>1000) memoryReports.shift(); return 'memory';
}
async function listReports(limit){
  if (SUPABASE_URL && SUPABASE_KEY) {
    const resp = await fetch(SUPABASE_URL.replace(/\/$/,'') + '/rest/v1/parking_reports?select=*&order=created_at.desc&limit='+limit, {headers:{apikey:SUPABASE_KEY}});
    if(!resp.ok) throw new Error('report db failed '+resp.status);
    return await resp.json();
  }
  return memoryReports.slice(-limit).reverse();
}
function readBody(req){ return new Promise((resolve,reject)=>{let d='';req.on('data',c=>{d+=c;if(d.length>20000)req.destroy();});req.on('end',()=>resolve(d));req.on('error',reject);}); }


async function getToken() {
  if (token && Date.now() < tokenExp - 60000) return token;
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  const r = await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error('TDX token failed: ' + r.status);
  const j = await r.json();
  token = j.access_token; tokenExp = Date.now() + (j.expires_in || 86400) * 1000;
  return token;
}

// Quota guard: segment geometry and charge-time rules barely change,
// so cache them 24h; only availability is truly live (5 min).
// This cuts each city query from 3 TDX calls to ~1 in steady state.
function ttlFor(path) {
  if (path.includes('ParkingSegmentAvailability')) return 5 * 60 * 1000;
  return 24 * 60 * 60 * 1000;
}

async function tdx(path) {
  const key = path;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlFor(path)) return hit.data;
  const t = await getToken();
  const r = await fetch('https://tdx.transportdata.tw/api/basic' + path, { headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' } });
  if (!r.ok) throw new Error('TDX API failed: ' + r.status + ' ' + path);
  const data = await r.json();
  cache.set(key, { at: Date.now(), data });
  return data;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Key');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if (!CLIENT_ID || !CLIENT_SECRET) { res.statusCode = 500; return res.end(JSON.stringify({ error: 'TDX_CLIENT_ID / TDX_CLIENT_SECRET not set' })); }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') return res.end(JSON.stringify({ ok: true, configured: true, reportStorage: (SUPABASE_URL&&SUPABASE_KEY)?'db':'memory' }));
    if (url.pathname === '/report' && req.method === 'POST') {
      const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
      const now = Date.now(); const hits = (rate.get(ip)||[]).filter(t=>now-t<60000);
      if (hits.length >= 10) { res.statusCode=429; return res.end(JSON.stringify({error:'too many reports'})); }
      hits.push(now); rate.set(ip,hits);
      const body = JSON.parse(await readBody(req) || '{}');
      const allowed = ['available','full','left','driving','circling','parked'];
      if (!allowed.includes(body.type)) { res.statusCode=400; return res.end(JSON.stringify({error:'bad type'})); }
      if (checkCooldown(ip, clean(body.segmentId || body.segment_id,80), body.type, res)) return; const report = { type: body.type, city: clean(body.city,40)||null, district: clean(body.district,40)||null, segment_id: clean(body.segmentId,80)||null, segment_name: clean(body.segmentName,120)||null, predicted_probability: Number.isFinite(body.predictedProbability)?Math.max(0,Math.min(100,body.predictedProbability)):null, lat: Number.isFinite(body.lat)?Math.round(body.lat*10000)/10000:null, lng: Number.isFinite(body.lng)?Math.round(body.lng*10000)/10000:null, speed_kmh: Number.isFinite(body.speedKmh)?Math.round(body.speedKmh):null, source: clean(body.source,40)||'app' };
      const storage = await saveReport(report); markCooldown(ip, clean(body.segmentId || body.segment_id,80), body.type);
      return res.end(JSON.stringify({ ok:true, storage }));
    }
    /* Public aggregate-only summary for the dashboard. Never return raw reports or location fields (lat/lng/segment_id/segment_name). Counts are based on the most recent 1000 reports. */ if (url.pathname === '/reports/summary' && req.method === 'GET') { const reports = await listReports(1000); const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); const today = dayKey(new Date()); const byType = {}; const cityCounts = {}; const dailyCounts = {}; let todayCount = 0; let latest = null; for (const r of reports) { const type = typeof r.type === 'string' && r.type ? r.type : 'unknown'; byType[type] = (byType[type] || 0) + 1; const city = typeof r.city === 'string' && r.city ? r.city : 'unknown'; cityCounts[city] = (cityCounts[city] || 0) + 1; const at = r.created_at ? new Date(r.created_at) : null; if (at && !isNaN(at)) { const day = dayKey(at); dailyCounts[day] = (dailyCounts[day] || 0) + 1; if (day === today) todayCount++; if (!latest || at > latest) latest = at; } } const last7Days = []; const base = new Date(today + 'T12:00:00Z'); for (let i = 6; i >= 0; i--) { const day = new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10); last7Days.push({ date: day, count: dailyCounts[day] || 0 }); } const byCity = Object.entries(cityCounts).map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count).slice(0, 10); return res.end(JSON.stringify({ total: reports.length, today: todayCount, byType, byCity, last7Days, latestReportAt: latest ? latest.toISOString() : null, generatedAt: new Date().toISOString(), limit: 1000 })); } if (url.pathname === '/reports' && req.method === 'GET') {
      if (!ADMIN_KEY || req.headers['x-admin-key'] !== ADMIN_KEY) { res.statusCode=401; return res.end(JSON.stringify({error:'admin key required'})); }
      const limit = Math.min(1000, Math.max(1, parseInt(url.searchParams.get('limit')||'200')));
      return res.end(JSON.stringify({ reports: await listReports(limit) }));
    }
    const m = url.pathname.match(/^\/city\/([A-Za-z]+)$/);
    if (m) {
      const city = m[1];
      const [segments, availability, chargeTimes] = await Promise.all([
        tdx(`/v1/Parking/OnStreet/ParkingSegment/City/${city}?$format=JSON`),
        tdx(`/v1/Parking/OnStreet/ParkingSegmentAvailability/City/${city}?$format=JSON`).catch(e => ({ error: String(e) })),
        tdx(`/v1/Parking/OnStreet/ParkingSegmentChargeTime/City/${city}?$format=JSON`).catch(e => ({ error: String(e) })),
      ]);
      return res.end(JSON.stringify({ city, fetchedAt: new Date().toISOString(), segments, availability, chargeTimes }));
    }
    res.statusCode = 404; res.end(JSON.stringify({ error: 'not found', usage: '/city/Taipei' }));
  } catch (e) { res.statusCode = 502; res.end(JSON.stringify({ error: String(e) })); }
});
server.listen(PORT, () => console.log('TDX parking proxy listening on ' + PORT));

// Anti-spam: 5-minute cooldown per IP + segment_id (IP + type when segment_id is empty).
const cooldown = new Map();
const COOLDOWN_MS = 5 * 60 * 1000;
function cooldownKey(ip, segmentId, type) {
  return ip + '|' + (segmentId || type);
}
function checkCooldown(ip, segmentId, type, res) {
  const last = cooldown.get(cooldownKey(ip, segmentId, type));
  if (!last) return false;
  const remainingMs = COOLDOWN_MS - (Date.now() - last);
  if (remainingMs <= 0) return false;
  res.statusCode = 429;
  res.end(JSON.stringify({ error: 'cooldown', retryAfterSeconds: Math.ceil(remainingMs / 1000) }));
  return true;
}
function markCooldown(ip, segmentId, type) {
  cooldown.set(cooldownKey(ip, segmentId, type), Date.now());
}
setInterval(() => {
  const now = Date.now();
  for (const [key, at] of cooldown) if (now - at >= COOLDOWN_MS) cooldown.delete(key);
  for (const [ip, hits] of rate) {
    const fresh = hits.filter(t => now - t < 60000);
    if (fresh.length) rate.set(ip, fresh); else rate.delete(ip);
  }
}, 60000).unref();

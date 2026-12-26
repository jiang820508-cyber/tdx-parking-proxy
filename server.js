const http = require('http');
const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.TDX_CLIENT_ID;
const CLIENT_SECRET = process.env.TDX_CLIENT_SECRET;
let token = null, tokenExp = 0;
const cache = new Map();

async function getToken() {
  if (token && Date.now() < tokenExp - 60000) return token;
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  const r = await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error('TDX token failed: ' + r.status);
  const j = await r.json();
  token = j.access_token; tokenExp = Date.now() + (j.expires_in || 86400) * 1000;
  return token;
}

async function tdx(path) {
  const key = path;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
  const t = await getToken();
  const r = await fetch('https://tdx.transportdata.tw/api/basic' + path, { headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' } });
  if (!r.ok) throw new Error('TDX API failed: ' + r.status + ' ' + path);
  const data = await r.json();
  cache.set(key, { at: Date.now(), data });
  return data;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if (!CLIENT_ID || !CLIENT_SECRET) { res.statusCode = 500; return res.end(JSON.stringify({ error: 'TDX_CLIENT_ID / TDX_CLIENT_SECRET not set' })); }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') return res.end(JSON.stringify({ ok: true, configured: true }));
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

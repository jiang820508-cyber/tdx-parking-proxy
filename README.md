# TDX parking proxy v2
- GET /health
- GET /city/Taipei
- POST /report  {type: available|full|left|driving|circling|parked, city, district, segmentId, segmentName, predictedProbability, lat, lng, speedKmh, source}
- GET /reports?limit=200  header X-Admin-Key: REPORT_ADMIN_KEY

Env: TDX_CLIENT_ID, TDX_CLIENT_SECRET, SUPABASE_URL, SUPABASE_SERVICE_KEY, REPORT_ADMIN_KEY
Without Supabase env, reports are memory-only and lost on sleep/restart.

Supabase SQL:
create table parking_reports (
  id bigint generated always as identity primary key,
  created_at timestamptz default now(),
  type text, city text, district text, segment_id text, segment_name text,
  predicted_probability numeric, lat numeric, lng numeric, speed_kmh numeric, source text
);
alter table parking_reports enable row level security;

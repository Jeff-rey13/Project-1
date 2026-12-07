-- Local development only: 240 synthetic plans across 14 HDB towns.
-- ALL DATA IS SYNTHETIC. Never run against production.

with towns (n, town, lat, lon) as (
  values
    (1,  'Ang Mo Kio',    1.3691, 103.8454),
    (2,  'Bedok',         1.3236, 103.9273),
    (3,  'Bishan',        1.3526, 103.8352),
    (4,  'Bukit Batok',   1.3590, 103.7637),
    (5,  'Choa Chu Kang', 1.3840, 103.7470),
    (6,  'Hougang',       1.3612, 103.8863),
    (7,  'Jurong West',   1.3404, 103.7090),
    (8,  'Punggol',       1.3984, 103.9072),
    (9,  'Queenstown',    1.2942, 103.7861),
    (10, 'Sengkang',      1.3868, 103.8914),
    (11, 'Tampines',      1.3496, 103.9568),
    (12, 'Toa Payoh',     1.3343, 103.8563),
    (13, 'Woodlands',     1.4382, 103.7890),
    (14, 'Yishun',        1.4304, 103.8354)
),
s as (
  select g,
         1 + floor(random() * 14)::int            as n,
         1 + floor(random() * 3)::int             as t,
         current_date - floor(power(random(), 1.8) * 1000)::int as d  -- skewed toward recent
  from generate_series(1, 240) as g
)
insert into survey_plans
  (plan_id, survey_type, town, block, survey_date, status, surveyor, file_format, lat, lon)
select
  (array['TOP', 'LID', 'REC'])[s.t] || '-' || extract(year from s.d)::int || '-' || lpad(s.g::text, 4, '0'),
  (array['Engineering Topo', '3D LiDAR Interior', 'Recess Area'])[s.t],
  towns.town,
  'Blk ' || (100 + floor(random() * 880)::int)::text || (array['', '', '', 'A', 'B'])[1 + floor(random() * 5)::int],
  s.d,
  case
    when s.d < current_date - 365 then
      case when random() < 0.95 then 'Approved' else 'QC' end
    else (array['Requested', 'Fieldwork', 'Processing', 'QC', 'Approved'])[1 + floor(random() * 5)::int]
  end,
  (array['Tan W. L.', 'Nur Aisyah R.', 'Rajesh K.', 'Lim S. H.', 'Goh J. M.', 'Priya S.'])[1 + floor(random() * 6)::int],
  (array['DWG', 'LAS', 'PDF'])[s.t],
  round((towns.lat + (random() - 0.5) * 0.016)::numeric, 6),
  round((towns.lon + (random() - 0.5) * 0.016)::numeric, 6)
from s
join towns using (n)
on conflict (plan_id) do nothing;

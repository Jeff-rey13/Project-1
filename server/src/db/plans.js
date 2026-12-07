// Plan queries. Everything is a postgres.js tagged template: values are
// always bind parameters, and fragments are only ever chosen, never built.

const COLUMNS = ['plan_id', 'survey_type', 'town', 'block', 'street', 'postal',
  'status', 'surveyor', 'file_format', 'lat', 'lon', 'source']

// Filters shared by list, facets and CSV. `skip` leaves out the town or stage
// filter so each facet counts across the other one.
function where(sql, f, skip = {}) {
  const pattern = f.q ? `%${f.q}%` : null
  return sql`
    where true
    ${f.types.length ? sql`and survey_type in ${sql(f.types)}` : sql``}
    ${f.from ? sql`and survey_date >= ${f.from}` : sql``}
    ${f.to ? sql`and survey_date <= ${f.to}` : sql``}
    ${f.bbox ? sql`and geom && st_makeenvelope(${f.bbox.w}, ${f.bbox.s}, ${f.bbox.e}, ${f.bbox.n}, 4326)` : sql``}
    ${pattern ? sql`and (plan_id ilike ${pattern} or block ilike ${pattern} or street ilike ${pattern})` : sql``}
    ${!skip.towns && f.towns.length ? sql`and town in ${sql(f.towns)}` : sql``}
    ${!skip.stages && f.stages.length ? sql`and status in ${sql(f.stages)}` : sql``}
  `
}

function order(sql, sort) {
  switch (sort) {
    case 'survey_date.asc': return sql`order by survey_date asc, plan_id asc`
    case 'plan_id.asc': return sql`order by plan_id asc`
    case 'plan_id.desc': return sql`order by plan_id desc`
    default: return sql`order by survey_date desc, plan_id desc`
  }
}

function after(sql, sort, c) {
  if (!c) return sql``
  switch (sort) {
    case 'survey_date.asc': return sql`and (survey_date, plan_id) > (${c.value}::date, ${c.planId})`
    case 'plan_id.asc': return sql`and plan_id > ${c.planId}`
    case 'plan_id.desc': return sql`and plan_id < ${c.planId}`
    default: return sql`and (survey_date, plan_id) < (${c.value}::date, ${c.planId})`
  }
}

const select = sql => sql`select ${sql(COLUMNS)}, to_char(survey_date, 'YYYY-MM-DD') as survey_date from survey_plans`

export function listPlans(sql, f, cursor) {
  return sql`${select(sql)} ${where(sql, f)} ${after(sql, f.sort, cursor)} ${order(sql, f.sort)} limit ${f.limit + 1}`
}

export async function facets(sql, f) {
  const [towns, stages, [{ total }]] = await Promise.all([
    sql`select town, count(*) filter (where ${f.stages.length ? sql`status in ${sql(f.stages)}` : sql`true`})::int as n
        from survey_plans ${where(sql, f, { towns: true, stages: true })} group by town order by town`,
    sql`select status, count(*)::int as n from survey_plans ${where(sql, f, { stages: true })} group by status`,
    sql`select count(*)::int as total from survey_plans ${where(sql, f)}`,
  ])
  return {
    total,
    towns: towns.map(r => ({ town: r.town, count: r.n })),
    stages: Object.fromEntries(stages.map(r => [r.status, r.n])),
  }
}

export async function getPlan(sql, planId) {
  const [row] = await sql`${select(sql)} where plan_id = ${planId}`
  return row || null
}

// Streams rows in batches, without holding the full result in memory.
export function streamPlans(sql, f, max) {
  return sql`${select(sql)} ${where(sql, f)} ${order(sql, f.sort)} limit ${max}`.cursor(1000)
}

export function logEvent(sql, { action, actorId = null, planId = null, importId = null, detail = {} }) {
  return sql`insert into plan_events (action, actor_id, plan_id, import_id, detail)
             values (${action}, ${actorId}, ${planId}, ${importId}, ${sql.json(detail)})`
}

export async function ping(sql) {
  await sql`select 1`
}

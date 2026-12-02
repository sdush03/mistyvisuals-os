const { pool } = require('../db')
const { sortTeamRoles } = require('./sortTeamRoles')

function cleanEventName(str) {
  if (!str) return ''
  return String(str)
    .replace(/^[^']+'s\s*/i, '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim()
    .toLowerCase()
}

function formatLocalYMD(dateVal) {
  if (!dateVal) return null
  const d = new Date(dateVal)
  if (isNaN(d.getTime())) return null
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function resolveQuoteEventType(e) {
  if (!e) return ''
  const origType = (e.originalType || '').trim()
  const customName = (e.name || e.event_type || e.eventType || e.type || '').trim()
  if (origType) {
    const hasGroomOrBride = /\(\s*(groom|bride)\s*\)/i.test(origType)
    return (hasGroomOrBride && customName) ? customName : origType
  }
  return customName
}

function parseJson(val) {
  if (!val) return null
  if (typeof val === 'string') {
    try { return JSON.parse(val) } catch { return null }
  }
  return val
}

/**
 * Resolve the active agreed quote version for a project, ignoring SUPERSEDED and unaccepted drafts.
 */
async function resolveAgreedQuoteVersion(project, client) {
  let qvRow = null

  if (project.quote_group_id) {
    const res = await client.query(
      `SELECT id, draft_data_json
       FROM quote_versions
       WHERE quote_group_id = $1 AND status IN ('ACCEPTED', 'ADVANCE_AWAITING')
       ORDER BY version_number DESC
       LIMIT 1`,
      [project.quote_group_id]
    )
    qvRow = res.rows[0] || null
  }

  if (!qvRow && project.lead_id) {
    const res = await client.query(
      `SELECT qv.id, qv.draft_data_json
       FROM quote_versions qv
       JOIN quote_groups qg ON qg.id = qv.quote_group_id
       WHERE qg.lead_id = $1 AND qv.status IN ('ACCEPTED', 'ADVANCE_AWAITING')
       ORDER BY qv.version_number DESC
       LIMIT 1`,
      [project.lead_id]
    )
    qvRow = res.rows[0] || null
  }

  if (!qvRow && project.quote_version_id) {
    const res = await client.query(
      `SELECT id, draft_data_json FROM quote_versions WHERE id = $1`,
      [project.quote_version_id]
    )
    qvRow = res.rows[0] || null
  }

  if (!qvRow) return null

  let draftData = parseJson(qvRow.draft_data_json) || {}
  if (!Array.isArray(draftData.events) || !Array.isArray(draftData.pricingItems)) {
    const snapRes = await client.query(
      `SELECT snapshot_json FROM proposal_snapshots
       WHERE quote_version_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [qvRow.id]
    )
    const snap = parseJson(snapRes.rows[0]?.snapshot_json)
    const snapDraft = snap?.draftData || snap?.draft_data
    if (snapDraft) draftData = snapDraft
  }

  return { versionId: qvRow.id, draftData }
}

/**
 * Resolve agreed team roles & quantities per project_event from the active agreed quote,
 * mapping snapshot pricingItems (catalogId / label) back to configured operational_roles.
 *
 * Returns { agreedByEventId: Map<string, Array<{role, operationalRoleId, quantity}> | null>, operationalRoles: Array }
 */
async function getAgreedTeamByEvent(project, projectEvents, client = pool) {
  const opRes = await client.query(
    `SELECT id, category, name, active FROM operational_roles ORDER BY active DESC, category, name`
  )
  const operationalRoles = opRes.rows
  const opById = new Map(operationalRoles.map(r => [Number(r.id), r]))
  const opByName = new Map(operationalRoles.map(r => [r.name.trim().toLowerCase(), r]))

  const agreedByEventId = new Map()
  for (const pe of projectEvents) {
    agreedByEventId.set(pe.id, null)
  }

  if (!project || !projectEvents.length) {
    return { agreedByEventId, operationalRoles }
  }

  const agreed = await resolveAgreedQuoteVersion(project, client)
  if (!agreed) {
    return { agreedByEventId, operationalRoles }
  }

  const quoteEvents = Array.isArray(agreed.draftData?.events) ? agreed.draftData.events : []
  const pricingItems = Array.isArray(agreed.draftData?.pricingItems) ? agreed.draftData.pricingItems : []
  if (!quoteEvents.length) {
    return { agreedByEventId, operationalRoles }
  }

  // Load team_role_catalog to map snapshot catalogId -> operational_role_id
  const catRes = await client.query(`SELECT id, name, operational_role_id FROM team_role_catalog`)
  const catById = new Map(catRes.rows.map(c => [Number(c.id), c]))

  // Aggregate TEAM_ROLE items per quoteEventId
  const teamByQuoteEventId = new Map()
  for (const item of pricingItems) {
    const isTeam = item.itemType === 'TEAM_ROLE' || item.type === 'TEAM_ROLE'
    const qty = Number(item.quantity || 0)
    if (!isTeam || qty <= 0 || !item.eventId) continue

    const catEntry = item.catalogId ? catById.get(Number(item.catalogId)) : null
    let opRole = catEntry?.operational_role_id ? opById.get(Number(catEntry.operational_role_id)) : null
    if (!opRole && item.label) {
      opRole = opByName.get(String(item.label).trim().toLowerCase()) || null
    }
    if (!opRole && catEntry?.name) {
      opRole = opByName.get(String(catEntry.name).trim().toLowerCase()) || null
    }

    const roleName = opRole ? opRole.name : String(item.label || catEntry?.name || 'Crew').trim()
    const operationalRoleId = opRole ? Number(opRole.id) : null
    const operationalRoleCategory = opRole ? opRole.category : null

    // Assistants are not assigned as crew slots on events
    if (/\bassistant\b/i.test(roleName) || (operationalRoleCategory && operationalRoleCategory.trim().toLowerCase() === 'assistant')) {
      continue
    }

    const aggKey = operationalRoleId ? `op:${operationalRoleId}` : `name:${roleName.toLowerCase()}`

    if (!teamByQuoteEventId.has(item.eventId)) {
      teamByQuoteEventId.set(item.eventId, new Map())
    }
    const roleMap = teamByQuoteEventId.get(item.eventId)
    const existing = roleMap.get(aggKey)
    if (existing) {
      existing.quantity += qty
    } else {
      roleMap.set(aggKey, { role: roleName, operationalRoleId, operationalRoleCategory, quantity: qty })
    }
  }

  // Match projectEvents -> quoteEvents (3-pass, 1-to-1)
  const matchedQuoteIndices = new Set()
  const matchedProjectEventIds = new Set()

  const assignMatch = (pe, qIdx) => {
    matchedProjectEventIds.add(pe.id)
    matchedQuoteIndices.add(qIdx)
    const qEv = quoteEvents[qIdx]
    const roleMap = teamByQuoteEventId.get(qEv.id)
    agreedByEventId.set(pe.id, roleMap ? sortTeamRoles(Array.from(roleMap.values()), r => r.role) : [])
  }

  // Pass A: explicit project_event_id or direct ID match
  for (const pe of projectEvents) {
    const qIdx = quoteEvents.findIndex((q, idx) =>
      !matchedQuoteIndices.has(idx) &&
      ((q.project_event_id && q.project_event_id === pe.id) || (q.id && q.id === pe.id))
    )
    if (qIdx !== -1) assignMatch(pe, qIdx)
  }

  // Pass B: lead_event_id match
  for (const pe of projectEvents) {
    if (matchedProjectEventIds.has(pe.id) || !pe.lead_event_id) continue
    const qIdx = quoteEvents.findIndex((q, idx) =>
      !matchedQuoteIndices.has(idx) &&
      q.lead_event_id && Number(q.lead_event_id) === Number(pe.lead_event_id)
    )
    if (qIdx !== -1) assignMatch(pe, qIdx)
  }

  // Pass C: cleaned event name match (preferring same date when duplicates exist)
  for (const pe of projectEvents) {
    if (matchedProjectEventIds.has(pe.id)) continue
    const peClean = cleanEventName(pe.event_type)
    if (!peClean) continue
    const peDate = formatLocalYMD(pe.event_date)

    const candidates = quoteEvents
      .map((q, idx) => ({ q, idx }))
      .filter(({ q, idx }) => !matchedQuoteIndices.has(idx) && cleanEventName(resolveQuoteEventType(q)) === peClean)

    if (candidates.length > 0) {
      const exactDate = peDate
        ? candidates.find(({ q }) => formatLocalYMD(q.date || q.event_date) === peDate)
        : null
      assignMatch(pe, (exactDate || candidates[0]).idx)
    }
  }

  return { agreedByEventId, operationalRoles }
}

module.exports = { getAgreedTeamByEvent }

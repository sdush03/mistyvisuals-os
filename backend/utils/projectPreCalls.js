const { pool } = require('../db')
const { getAgreedTeamByEvent } = require('./getAgreedTeamByEvent')

const CLUSTER_GAP_DAYS = 30
const PRECALL_LEAD_DAYS = 15

function toYmd(raw) {
  if (!raw) return null
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return null
    const y = raw.getFullYear()
    const m = String(raw.getMonth() + 1).padStart(2, '0')
    const d = String(raw.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = String(raw).trim()
  const match = s.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match) return match[1]
  const parsed = new Date(s)
  if (isNaN(parsed.getTime())) return null
  return toYmd(parsed)
}

function isValidEventYmd(ymd) {
  return Boolean(ymd && ymd !== '2099-01-01')
}

function parseYmdUtcMs(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

function diffDaysYmd(aYmd, bYmd) {
  return Math.round((parseYmdUtcMs(aYmd) - parseYmdUtcMs(bYmd)) / 86400000)
}

function addDaysYmd(ymd, deltaDays) {
  const dt = new Date(parseYmdUtcMs(ymd) + deltaDays * 86400000)
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatShortDate(ymd) {
  if (!ymd) return 'TBD'
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

function formatDateRangeLabel(startYmd, endYmd) {
  if (!startYmd) return 'Pending Dates'
  if (!endYmd || startYmd === endYmd) return formatShortDate(startYmd)
  const [sy, sm, sd] = startYmd.split('-').map(Number)
  const [ey, em, ed] = endYmd.split('-').map(Number)
  const sDt = new Date(Date.UTC(sy, sm - 1, sd))
  const eDt = new Date(Date.UTC(ey, em - 1, ed))
  const sMon = sDt.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })
  const eMon = eDt.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })
  if (sy === ey && sm === em) {
    return `${sd}–${ed} ${sMon} ${sy}`
  }
  if (sy === ey) {
    return `${sd} ${sMon} – ${ed} ${eMon} ${sy}`
  }
  return `${formatShortDate(startYmd)} – ${formatShortDate(endYmd)}`
}

function buildClusterLabel(clusterEvents, startYmd, endYmd) {
  const uniqueNames = []
  const seen = new Set()
  for (const ev of clusterEvents) {
    const raw = (ev.event_type || 'Event').trim()
    const key = raw.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      uniqueNames.push(raw)
    }
  }
  let namePart = 'Shoot Events'
  if (uniqueNames.length === 1) {
    namePart = uniqueNames[0]
  } else if (uniqueNames.length === 2) {
    namePart = `${uniqueNames[0]} & ${uniqueNames[1]}`
  } else if (uniqueNames.length >= 3) {
    namePart = `${uniqueNames[0]}, ${uniqueNames[1]} +${uniqueNames.length - 2}`
  }
  const datePart = formatDateRangeLabel(startYmd, endYmd)
  return `${namePart} · ${datePart}`
}

/**
 * Groups active project events into clusters separated by > 30 days.
 * Undated active events (TBD / 2099-01-01) are placed in a trailing 'Pending Dates' cluster.
 */
function clusterProjectEvents(events, gapThresholdDays = CLUSTER_GAP_DAYS) {
  const activeEvents = (events || []).filter(
    ev => !ev.status || String(ev.status).toLowerCase() === 'active'
  )

  const dated = []
  const undated = []

  for (const ev of activeEvents) {
    const ymd = toYmd(ev.event_date)
    if (isValidEventYmd(ymd)) {
      dated.push({ ...ev, _ymd: ymd })
    } else {
      undated.push(ev)
    }
  }

  dated.sort((a, b) => {
    if (a._ymd !== b._ymd) return a._ymd < b._ymd ? -1 : 1
    const ac = a.created_at ? new Date(a.created_at).getTime() : 0
    const bc = b.created_at ? new Date(b.created_at).getTime() : 0
    return ac - bc
  })

  const clusters = []
  let current = null

  for (const ev of dated) {
    if (!current) {
      current = {
        events: [ev],
        startYmd: ev._ymd,
        endYmd: ev._ymd,
      }
      continue
    }
    const gap = diffDaysYmd(ev._ymd, current.endYmd)
    if (gap > gapThresholdDays) {
      clusters.push(current)
      current = {
        events: [ev],
        startYmd: ev._ymd,
        endYmd: ev._ymd,
      }
    } else {
      current.events.push(ev)
      if (ev._ymd > current.endYmd) current.endYmd = ev._ymd
    }
  }
  if (current) clusters.push(current)

  const result = clusters.map((c, idx) => ({
    clusterIndex: idx + 1,
    clusterLabel: buildClusterLabel(c.events, c.startYmd, c.endYmd),
    clusterStartDate: c.startYmd,
    clusterEndDate: c.endYmd,
    dueDate: addDaysYmd(c.startYmd, -PRECALL_LEAD_DAYS),
    eventIds: c.events.map(e => e.id),
  }))

  if (undated.length > 0) {
    result.push({
      clusterIndex: result.length + 1,
      clusterLabel: buildClusterLabel(undated, null, null),
      clusterStartDate: null,
      clusterEndDate: null,
      dueDate: null,
      eventIds: undated.map(e => e.id),
    })
  }

  return result
}

/**
 * Recomputes project_pre_calls & project_pre_call_events for a project,
 * preserving scheduled/completed state via event-ID overlap matching.
 */
async function syncProjectPreCalls(projectId, externalClient = null) {
  const client = externalClient || (await pool.connect())
  const ownsClient = !externalClient

  try {
    if (ownsClient) await client.query('BEGIN')

    const projRes = await client.query(
      `SELECT id, creative_director_id FROM projects WHERE id = $1 FOR UPDATE`,
      [projectId]
    )
    if (!projRes.rows.length) {
      if (ownsClient) await client.query('COMMIT')
      return []
    }
    const project = projRes.rows[0]

    const evRes = await client.query(
      `SELECT id, event_type, event_date, status, created_at
       FROM project_events
       WHERE project_id = $1 AND (status IS NULL OR status = 'active')
       ORDER BY event_date ASC NULLS LAST, created_at ASC`,
      [projectId]
    )

    const newClusters = clusterProjectEvents(evRes.rows)

    const existingPreCallsRes = await client.query(
      `SELECT * FROM project_pre_calls WHERE project_id = $1 ORDER BY cluster_index ASC`,
      [projectId]
    )
    const existingPreCalls = existingPreCallsRes.rows

    const existingLinksRes = await client.query(
      `SELECT pce.pre_call_id, pce.project_event_id
       FROM project_pre_call_events pce
       JOIN project_pre_calls ppc ON ppc.id = pce.pre_call_id
       WHERE ppc.project_id = $1`,
      [projectId]
    )

    const existingEventSetByPreCall = new Map()
    for (const row of existingLinksRes.rows) {
      if (!existingEventSetByPreCall.has(row.pre_call_id)) {
        existingEventSetByPreCall.set(row.pre_call_id, new Set())
      }
      existingEventSetByPreCall.get(row.pre_call_id).add(row.project_event_id)
    }

    // Match each new cluster to an existing pre-call row to preserve status, schedule & notes
    const usedExistingIds = new Set()
    const matched = newClusters.map(cluster => {
      const clusterSet = new Set(cluster.eventIds)
      let bestMatch = null
      let bestScore = -1

      for (const ex of existingPreCalls) {
        if (usedExistingIds.has(ex.id)) continue
        const exEvents = existingEventSetByPreCall.get(ex.id) || new Set()
        let overlap = 0
        for (const eid of clusterSet) {
          if (exEvents.has(eid)) overlap++
        }
        // Score: overlap count * 100 + progress bonus (completed=30, scheduled=20, notes=10)
        if (overlap > 0) {
          const progressBonus =
            (ex.is_precall_done ? 30 : 0) +
            (ex.status === 'scheduled' ? 20 : 0) +
            (ex.notes ? 10 : 0)
          const score = overlap * 100 + progressBonus
          if (score > bestScore) {
            bestScore = score
            bestMatch = ex
          }
        }
      }

      // Fallback positional match if no event overlap (e.g., all events were replaced)
      if (!bestMatch) {
        const byIndex = existingPreCalls.find(
          ex => !usedExistingIds.has(ex.id) && Number(ex.cluster_index) === cluster.clusterIndex
        )
        if (byIndex) bestMatch = byIndex
      }

      if (bestMatch) usedExistingIds.add(bestMatch.id)
      return { cluster, existing: bestMatch }
    })

    // Delete any obsolete existing pre-calls not matched
    const survivingIds = new Set(matched.filter(m => m.existing).map(m => m.existing.id))
    for (const ex of existingPreCalls) {
      if (!survivingIds.has(ex.id)) {
        await client.query(`DELETE FROM project_pre_calls WHERE id = $1`, [ex.id])
      }
    }

    // Temporarily move surviving rows to negative cluster_index to prevent UNIQUE conflicts on reorder
    let tempIdx = -1
    for (const m of matched) {
      if (m.existing) {
        await client.query(
          `UPDATE project_pre_calls SET cluster_index = $1 WHERE id = $2`,
          [tempIdx--, m.existing.id]
        )
      }
    }

    const syncedRows = []
    for (const { cluster, existing } of matched) {
      let preCallId = null
      if (existing) {
        const upd = await client.query(
          `UPDATE project_pre_calls
           SET cluster_index = $1,
               cluster_label = $2,
               cluster_start_date = $3,
               cluster_end_date = $4,
               due_date = $5,
               assigned_to = COALESCE(assigned_to, $6),
               updated_at = NOW()
           WHERE id = $7
           RETURNING *`,
          [
            cluster.clusterIndex,
            cluster.clusterLabel,
            cluster.clusterStartDate,
            cluster.clusterEndDate,
            cluster.dueDate,
            project.creative_director_id || null,
            existing.id,
          ]
        )
        preCallId = upd.rows[0].id
        syncedRows.push(upd.rows[0])
      } else {
        const ins = await client.query(
          `INSERT INTO project_pre_calls (
             project_id, cluster_index, cluster_label,
             cluster_start_date, cluster_end_date, due_date,
             assigned_to, status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'needs_scheduling')
           RETURNING *`,
          [
            projectId,
            cluster.clusterIndex,
            cluster.clusterLabel,
            cluster.clusterStartDate,
            cluster.clusterEndDate,
            cluster.dueDate,
            project.creative_director_id || null,
          ]
        )
        preCallId = ins.rows[0].id
        syncedRows.push(ins.rows[0])
      }

      await client.query(`DELETE FROM project_pre_call_events WHERE pre_call_id = $1`, [preCallId])
      for (const eid of cluster.eventIds) {
        await client.query(
          `INSERT INTO project_pre_call_events (pre_call_id, project_event_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [preCallId, eid]
        )
      }
    }

    if (ownsClient) await client.query('COMMIT')
    return syncedRows
  } catch (err) {
    if (ownsClient) await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    if (ownsClient) client.release()
  }
}

/**
 * Syncs assigned_to on open (non-completed) pre-calls when project.creative_director_id changes.
 */
async function syncPreCallAssigneeFromCreativeDirector(projectId, previousCdId, newCdId, client = pool) {
  await client.query(
    `UPDATE project_pre_calls
     SET assigned_to = $1, updated_at = NOW()
     WHERE project_id = $2
       AND is_precall_done = FALSE
       AND (assigned_to IS NULL OR assigned_to = $3)`,
    [newCdId || null, projectId, previousCdId || -1]
  )
}

/**
 * Loads and enriches pre-calls with live checklist evaluation & unassigned crew info.
 */
async function getEnrichedProjectPreCalls(
  project,
  events,
  teamAssignments,
  agreedByEventId = null,
  client = pool
) {
  if (!project || !project.id) return []
  const projectId = project.id

  // Ensure pre-calls exist / stay in sync if active events exist without pre-call rows
  const existingCheck = await client.query(
    `SELECT COUNT(*)::int AS cnt FROM project_pre_calls WHERE project_id = $1`,
    [projectId]
  )
  const activeEvents = (events || []).filter(e => !e.status || String(e.status).toLowerCase() === 'active')
  if ((existingCheck.rows[0]?.cnt || 0) === 0 && activeEvents.length > 0) {
    await syncProjectPreCalls(projectId, client === pool ? null : client)
  }

  let resolvedAgreedMap = agreedByEventId
  if (!resolvedAgreedMap && activeEvents.length > 0) {
    const agreedRes = await getAgreedTeamByEvent(project, activeEvents, client)
    resolvedAgreedMap = agreedRes.agreedByEventId
  }

  const [pcRes, linksRes, onbRes, qRes] = await Promise.all([
    client.query(
      `SELECT ppc.*,
              u_ass.name AS assigned_to_name,
              u_ass.nickname AS assigned_to_nickname,
              u_comp.name AS completed_by_name,
              u_comp.nickname AS completed_by_nickname
       FROM project_pre_calls ppc
       LEFT JOIN users u_ass ON u_ass.id = ppc.assigned_to
       LEFT JOIN users u_comp ON u_comp.id = ppc.completed_by
       WHERE ppc.project_id = $1
       ORDER BY ppc.cluster_index ASC`,
      [projectId]
    ),
    client.query(
      `SELECT pce.pre_call_id, pce.project_event_id
       FROM project_pre_call_events pce
       JOIN project_pre_calls ppc ON ppc.id = pce.pre_call_id
       WHERE ppc.project_id = $1`,
      [projectId]
    ),
    client.query(
      `SELECT role, is_completed FROM client_onboarding_profiles WHERE project_id = $1`,
      [projectId]
    ),
    client.query(
      `SELECT status, completed_at FROM project_questionnaires WHERE project_id = $1 LIMIT 1`,
      [projectId]
    ),
  ])

  const eventById = new Map(activeEvents.map(e => [e.id, e]))
  const teamByEventId = new Map()
  for (const ta of teamAssignments || []) {
    if (!teamByEventId.has(ta.project_event_id)) teamByEventId.set(ta.project_event_id, [])
    teamByEventId.get(ta.project_event_id).push(ta)
  }

  const eventIdsByPreCall = new Map()
  for (const l of linksRes.rows) {
    if (!eventIdsByPreCall.has(l.pre_call_id)) eventIdsByPreCall.set(l.pre_call_id, [])
    eventIdsByPreCall.get(l.pre_call_id).push(l.project_event_id)
  }

  const brideOnbDone = Boolean(onbRes.rows.find(r => r.role === 'bride')?.is_completed)
  const groomOnbDone = Boolean(onbRes.rows.find(r => r.role === 'groom')?.is_completed)
  const autoOnboardingDone = brideOnbDone && groomOnbDone

  const questionnaire = qRes.rows[0] || null
  const questionnaireStatus = questionnaire?.status || 'not_started'
  const autoQuestionnaireDone = questionnaireStatus === 'completed'

  const todayYmd = toYmd(new Date())

  return pcRes.rows.map(row => {
    const linkedEventIds = eventIdsByPreCall.get(row.id) || []
    const clusterEvents = linkedEventIds.map(eid => eventById.get(eid)).filter(Boolean)

    let totalRequiredSlots = 0
    let totalFilledSlots = 0
    const unassignedEvents = []

    for (const ev of clusterEvents) {
      const assigned = teamByEventId.get(ev.id) || []
      const agreedRaw = resolvedAgreedMap ? resolvedAgreedMap.get(ev.id) : null
      const agreed = Array.isArray(agreedRaw)
        ? agreedRaw.filter(item => !/\bassistant\b/i.test(item.role || ''))
        : null

      if (agreed !== null && agreed.length > 0) {
        let evRequired = 0
        let evFilled = 0
        const usedIds = new Set()
        for (const req of agreed) {
          const qty = Number(req.quantity || 0)
          evRequired += qty
          const matches = assigned.filter(
            t => !usedIds.has(t.id) && (t.role || '').trim().toLowerCase() === (req.role || '').trim().toLowerCase()
          )
          const taken = Math.min(qty, matches.length)
          for (let i = 0; i < taken; i++) usedIds.add(matches[i].id)
          evFilled += taken
        }
        totalRequiredSlots += evRequired
        totalFilledSlots += evFilled
        if (evRequired > 0 && evFilled < evRequired) {
          unassignedEvents.push({
            id: ev.id,
            event_type: ev.event_type || 'Event',
            event_date: toYmd(ev.event_date),
            filled: evFilled,
            required: evRequired,
          })
        }
      } else {
        // Fallback when quote has no event-level role breakdown: at least 1 crew member required
        totalRequiredSlots += 1
        const evFilled = assigned.length > 0 ? 1 : 0
        totalFilledSlots += evFilled
        if (assigned.length === 0) {
          unassignedEvents.push({
            id: ev.id,
            event_type: ev.event_type || 'Event',
            event_date: toYmd(ev.event_date),
            filled: 0,
            required: 1,
          })
        }
      }
    }

    const autoCrewDone = clusterEvents.length > 0 && unassignedEvents.length === 0

    const onboardingCompleted =
      row.checklist_onboarding_override !== null && row.checklist_onboarding_override !== undefined
        ? Boolean(row.checklist_onboarding_override)
        : autoOnboardingDone

    const questionnaireCompleted =
      row.checklist_questionnaire_override !== null && row.checklist_questionnaire_override !== undefined
        ? Boolean(row.checklist_questionnaire_override)
        : autoQuestionnaireDone

    const crewCompleted =
      row.checklist_crew_override !== null && row.checklist_crew_override !== undefined
        ? Boolean(row.checklist_crew_override)
        : autoCrewDone

    const preCallDone = Boolean(row.is_precall_done)

    const dueYmd = toYmd(row.due_date)
    let urgency = 'upcoming'
    if (preCallDone) {
      urgency = 'completed'
    } else if (!dueYmd) {
      urgency = 'pending_dates'
    } else if (dueYmd < todayYmd) {
      urgency = 'overdue'
    } else if (dueYmd <= addDaysYmd(todayYmd, 7)) {
      urgency = 'due_soon'
    }

    const doneCount =
      (onboardingCompleted ? 1 : 0) +
      (questionnaireCompleted ? 1 : 0) +
      (crewCompleted ? 1 : 0) +
      (preCallDone ? 1 : 0)

    return {
      id: row.id,
      project_id: row.project_id,
      cluster_index: row.cluster_index,
      cluster_label: row.cluster_label,
      cluster_start_date: toYmd(row.cluster_start_date),
      cluster_end_date: toYmd(row.cluster_end_date),
      due_date: dueYmd,
      assigned_to: row.assigned_to,
      assigned_to_name: row.assigned_to_name || null,
      assigned_to_nickname: row.assigned_to_nickname || null,
      scheduled_at: row.scheduled_at,
      status: row.status,
      notes: row.notes || null,
      is_precall_done: preCallDone,
      completed_at: row.completed_at,
      completed_by: row.completed_by,
      completed_by_name: row.completed_by_name || null,
      completed_by_nickname: row.completed_by_nickname || null,
      urgency,
      event_ids: linkedEventIds,
      events_count: clusterEvents.length,
      assign_crew_url: `/projects/${projectId}#project-events`,
      checklist_summary: {
        completed: doneCount,
        total: 4,
      },
      checklist: {
        onboarding: {
          label: 'Couple onboarding',
          auto_completed: autoOnboardingDone,
          override: row.checklist_onboarding_override,
          is_completed: onboardingCompleted,
          bride_done: brideOnbDone,
          groom_done: groomOnbDone,
        },
        questionnaire: {
          label: 'Wedding questionnaire',
          auto_completed: autoQuestionnaireDone,
          override: row.checklist_questionnaire_override,
          is_completed: questionnaireCompleted,
          questionnaire_status: questionnaireStatus,
          completed_at: questionnaire?.completed_at || null,
        },
        crew_ready: {
          label: 'Events & crew',
          auto_completed: autoCrewDone,
          override: row.checklist_crew_override,
          is_completed: crewCompleted,
          filled_slots: totalFilledSlots,
          required_slots: totalRequiredSlots,
          unassigned_event_count: unassignedEvents.length,
          unassigned_events: unassignedEvents,
          assign_crew_url: `/projects/${projectId}#project-events`,
        },
        pre_call_done: {
          label: 'Final call & discussion',
          is_completed: preCallDone,
          completed_at: row.completed_at,
          completed_by_name: row.completed_by_nickname || row.completed_by_name || null,
        },
      },
    }
  })
}

module.exports = {
  CLUSTER_GAP_DAYS,
  PRECALL_LEAD_DAYS,
  clusterProjectEvents,
  syncProjectPreCalls,
  syncPreCallAssigneeFromCreativeDirector,
  getEnrichedProjectPreCalls,
}

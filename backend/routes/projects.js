module.exports = async function(api, opts) {
  const {
    requireAuth,
    requireAdmin,
    pool,
  } = opts;
  const { sortProjectEvents } = require('../utils/sortEvents');
  const { sortTeamRoles } = require('../utils/sortTeamRoles');
  const { resolveQuotePricing, resolveProjectQuotePricing, buildInvoiceLineItemsFromPricing } = require('../utils/quotePricing');
  const {
    syncProjectPreCalls,
    syncPreCallAssigneeFromCreativeDirector,
    getEnrichedProjectPreCalls,
  } = require('../utils/projectPreCalls');

  /* ===================== PERMISSION HELPERS ===================== */

  async function canEditProject(auth, projectIdOrUUID) {
    if (!auth) return false;
    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : [];
    if (roles.includes('admin')) return true;
    if (!auth.sub) return false;

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    let queryWhere = 'WHERE p.id = $1';
    if (!uuidRegex.test(projectIdOrUUID)) {
      queryWhere = 'WHERE p.slug = $1 OR p.name = $1';
    }

    const res = await pool.query(
      `SELECT p.id, p.project_manager_id, p.creative_director_id, l.assigned_user_id
       FROM projects p
       LEFT JOIN leads l ON l.id = p.lead_id
       ${queryWhere} LIMIT 1`,
      [projectIdOrUUID]
    );
    if (!res.rows.length) return false;
    const row = res.rows[0];
    return row.assigned_user_id === auth.sub || row.project_manager_id === auth.sub || row.creative_director_id === auth.sub;
  }

  async function canEditProjectEvent(auth, eventId) {
    if (!auth) return false;
    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : [];
    if (roles.includes('admin')) return true;
    if (!auth.sub) return false;

    const res = await pool.query(
      `SELECT p.project_manager_id, p.creative_director_id, l.assigned_user_id
       FROM project_events pe
       JOIN projects p ON p.id = pe.project_id
       LEFT JOIN leads l ON l.id = p.lead_id
       WHERE pe.id = $1 LIMIT 1`,
      [eventId]
    );
    if (!res.rows.length) return false;
    const row = res.rows[0];
    return row.assigned_user_id === auth.sub || row.project_manager_id === auth.sub || row.creative_director_id === auth.sub;
  }

  async function canEditDeliverable(auth, deliverableId) {
    if (!auth) return false;
    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : [];
    if (roles.includes('admin')) return true;
    if (!auth.sub) return false;

    const res = await pool.query(
      `SELECT p.project_manager_id, p.creative_director_id, l.assigned_user_id
       FROM project_deliverables pd
       JOIN projects p ON p.id = pd.project_id
       LEFT JOIN leads l ON l.id = p.lead_id
       WHERE pd.id = $1 LIMIT 1`,
      [deliverableId]
    );
    if (!res.rows.length) return false;
    const row = res.rows[0];
    return row.assigned_user_id === auth.sub || row.project_manager_id === auth.sub || row.creative_director_id === auth.sub;
  }

  async function canEditChecklist(auth, checklistId) {
    if (!auth) return false;
    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : [];
    if (roles.includes('admin')) return true;
    if (!auth.sub) return false;

    const res = await pool.query(
      `SELECT p.project_manager_id, p.creative_director_id, l.assigned_user_id
       FROM project_checklist pc
       JOIN projects p ON p.id = pc.project_id
       LEFT JOIN leads l ON l.id = p.lead_id
       WHERE pc.id = $1 LIMIT 1`,
      [checklistId]
    );
    if (!res.rows.length) return false;
    const row = res.rows[0];
    return row.assigned_user_id === auth.sub || row.project_manager_id === auth.sub || row.creative_director_id === auth.sub;
  }

  async function canEditPreCall(auth, preCallId) {
    if (!auth) return false;
    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : [];
    if (roles.includes('admin')) return true;
    if (!auth.sub) return false;

    const res = await pool.query(
      `SELECT ppc.assigned_to, p.project_manager_id, p.creative_director_id, l.assigned_user_id
       FROM project_pre_calls ppc
       JOIN projects p ON p.id = ppc.project_id
       LEFT JOIN leads l ON l.id = p.lead_id
       WHERE ppc.id = $1 LIMIT 1`,
      [preCallId]
    );
    if (!res.rows.length) return false;
    const row = res.rows[0];
    return (
      row.assigned_to === auth.sub ||
      row.assigned_user_id === auth.sub ||
      row.project_manager_id === auth.sub ||
      row.creative_director_id === auth.sub
    );
  }

  /* ===================== ASSIGNABLE STAFF ===================== */

  api.get('/projects/assignable-staff', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const roles = Array.isArray(auth.roles) ? auth.roles : auth.role ? [auth.role] : []
    const allowed = roles.some(r => ['admin', 'creative_director', 'sales'].includes(r)) || auth.role === 'admin'
    if (!allowed) {
      return reply.code(403).send({ error: 'Forbidden' })
    }

    const r = await pool.query(
      `SELECT
         u.id,
         u.name,
         u.nickname,
         u.role AS legacy_role,
         u.crew_type,
         u.operational_role_id,
         orole.name AS operational_role_name,
         orole.category AS operational_role_category,
         u.is_active,
         COALESCE(array_remove(array_agg(r.key), NULL), '{}') AS roles
       FROM users u
       LEFT JOIN operational_roles orole ON orole.id = u.operational_role_id
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
       WHERE u.is_active = true
       GROUP BY u.id, u.is_active, orole.name, orole.category
       ORDER BY u.name NULLS LAST, u.id ASC`
    )

    return r.rows.map(row => ({
      id: row.id,
      name: row.name,
      nickname: row.nickname,
      role: row.legacy_role,
      crew_type: row.crew_type,
      operational_role_id: row.operational_role_id,
      operational_role_name: row.operational_role_name,
      operational_role_category: row.operational_role_category,
      is_active: row.is_active,
      roles: row.roles,
    }))
  })

  /* ===================== LIST PROJECTS ===================== */

  api.get('/projects', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { status } = req.query || {}

    let where = ''
    const params = []
    if (status) {
      params.push(status)
      where = `WHERE p.status = $${params.length}`
    }

    const r = await pool.query(
      `SELECT p.id, p.name, p.status, p.start_date, p.end_date, p.city,
              p.is_destination, p.lead_id, p.created_at, p.slug, p.project_manager_id,
              p.creative_director_id,
              l.assigned_user_id,
              COALESCE(u_assigned.name, u.name) AS assigned_user_name,
              u.name AS project_manager_name,
              u.nickname AS project_manager_nickname,
              u_cd.name AS creative_director_name,
              u_cd.nickname AS creative_director_nickname,
              (
                SELECT COALESCE(json_agg(
                  json_build_object(
                    'id', pe.id,
                    'event_type', pe.event_type,
                    'event_date', pe.event_date,
                    'start_time', pe.start_time,
                    'slot', pe.slot,
                    'created_at', pe.created_at
                  ) ORDER BY pe.event_date ASC NULLS LAST, pe.created_at ASC
                ), '[]'::json)
                FROM project_events pe
                WHERE pe.project_id = p.id AND (pe.status IS NULL OR pe.status = 'active')
              ) AS events,
              COALESCE(
                (SELECT i.total_amount FROM invoices i WHERE i.project_id = p.id ORDER BY i.created_at DESC LIMIT 1),
                l.discounted_amount,
                l.amount_quoted,
                0
              ) AS amount,
              ps.snapshot_json AS _snapshot_json,
              qv.draft_data_json AS _qv_draft_data_json,
              qv.sales_override_price AS _qv_sales_override_price,
              qv.target_price AS _qv_target_price,
              l.amount_quoted AS _lead_amount_quoted,
              l.discounted_amount AS _lead_discounted_amount,
              (
                SELECT COUNT(*)::int
                FROM project_pre_calls ppc
                WHERE ppc.project_id = p.id AND ppc.is_precall_done = FALSE
              ) AS open_pre_calls_count,
              (
                SELECT ppc.due_date
                FROM project_pre_calls ppc
                WHERE ppc.project_id = p.id AND ppc.is_precall_done = FALSE AND ppc.due_date IS NOT NULL
                ORDER BY ppc.due_date ASC
                LIMIT 1
              ) AS next_pre_call_due,
              (
                SELECT COUNT(*)::int
                FROM project_events pe
                WHERE pe.project_id = p.id
                  AND (pe.status IS NULL OR pe.status = 'active')
                  AND NOT EXISTS (
                    SELECT 1 FROM project_team_assignments pta WHERE pta.project_event_id = pe.id
                  )
              ) AS unassigned_events_count
       FROM projects p
       LEFT JOIN users u ON u.id = p.project_manager_id
       LEFT JOIN users u_cd ON u_cd.id = p.creative_director_id
       LEFT JOIN leads l ON l.id = p.lead_id
       LEFT JOIN users u_assigned ON u_assigned.id = l.assigned_user_id
       LEFT JOIN proposal_snapshots ps ON ps.id = p.proposal_snapshot_id
       LEFT JOIN quote_versions qv ON qv.id = p.quote_version_id
       ${where}
       ORDER BY p.start_date ASC NULLS LAST, p.created_at DESC`,
      params
    )

    const isAdmin = Array.isArray(auth.roles) ? auth.roles.includes('admin') : auth.role === 'admin';
    const rows = r.rows.map(row => {
      const {
        _snapshot_json,
        _qv_draft_data_json,
        _qv_sales_override_price,
        _qv_target_price,
        _lead_amount_quoted,
        _lead_discounted_amount,
        ...cleanRow
      } = row;
      const canEdit = isAdmin || (!!auth.sub && (auth.sub === row.assigned_user_id || auth.sub === row.project_manager_id || auth.sub === row.creative_director_id));
      let resolvedAmount = row.amount;
      if (_snapshot_json) {
        const snap = typeof _snapshot_json === 'string' ? (() => { try { return JSON.parse(_snapshot_json); } catch { return {}; } })() : _snapshot_json;
        const p = resolveQuotePricing({
          draftData: snap?.draftData || snap?.draft_data || {},
          salesOverridePrice: snap?.salesOverridePrice,
          targetPrice: snap?.targetPrice,
        });
        if (p.final_price > 0) resolvedAmount = p.final_price;
      } else if (_qv_draft_data_json || _qv_sales_override_price || _qv_target_price) {
        const p = resolveQuotePricing({
          draftData: _qv_draft_data_json || {},
          salesOverridePrice: _qv_sales_override_price,
          targetPrice: _qv_target_price,
        });
        if (p.final_price > 0) resolvedAmount = p.final_price;
      } else if (_lead_discounted_amount || _lead_amount_quoted) {
        const p = resolveQuotePricing({
          leadAmountQuoted: _lead_amount_quoted,
          leadDiscountedAmount: _lead_discounted_amount,
        });
        if (p.final_price > 0) resolvedAmount = p.final_price;
      }
      return {
        ...cleanRow,
        amount: resolvedAmount,
        events: sortProjectEvents(cleanRow.events),
        can_edit: canEdit,
        canEdit: canEdit
      };
    });

    return { success: true, data: rows }
  })

  /* ===================== GET PROJECT ===================== */

  api.get('/projects/:id', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    let queryWhere = 'WHERE p.id = $1'
    if (!uuidRegex.test(id)) {
      queryWhere = 'WHERE p.slug = $1 OR p.name = $1'
    }

    // Project
    const projRes = await pool.query(
      `SELECT p.*,
              u.name AS project_manager_name,
              u.nickname AS project_manager_nickname,
              u_cd.name AS creative_director_name,
              u_cd.nickname AS creative_director_nickname,
              l.name AS lead_name,
              l.assigned_user_id,
              u_assigned.name AS assigned_user_name,
              l.phone_primary AS lead_phone,
              l.phone_secondary AS lead_phone_secondary,
              l.email AS lead_email,
              l.instagram AS lead_instagram,
              l.bride_name,
              l.bride_phone_primary,
              l.bride_phone_secondary,
              l.bride_email,
              l.bride_instagram,
              l.groom_name,
              l.groom_phone_primary,
              l.groom_phone_secondary,
              l.groom_email,
              l.groom_instagram
       FROM projects p
       LEFT JOIN users u ON u.id = p.project_manager_id
       LEFT JOIN users u_cd ON u_cd.id = p.creative_director_id
       LEFT JOIN leads l ON l.id = p.lead_id
       LEFT JOIN users u_assigned ON u_assigned.id = l.assigned_user_id
       ${queryWhere}`,
      [id]
    )
    if (!projRes.rows.length) {
      return reply.code(404).send({ error: 'Project not found' })
    }
    const project = projRes.rows[0]
    const actualProjectId = project.id

    const isAdmin = Array.isArray(auth.roles) ? auth.roles.includes('admin') : auth.role === 'admin';
    const canEdit = isAdmin || (!!auth.sub && (auth.sub === project.assigned_user_id || auth.sub === project.project_manager_id || auth.sub === project.creative_director_id));
    project.can_edit = canEdit;
    project.canEdit = canEdit;

    // Fetch couple onboarding profiles (authorized admin/team only)
    try {
      const onbRes = await pool.query(
        `SELECT id, role, name, phone_primary, phone_secondary, email, instagram, selfie_url, is_completed, completed_at, updated_at
         FROM client_onboarding_profiles
         WHERE project_id = $1`,
        [actualProjectId]
      );
      const brideProfile = onbRes.rows.find(r => r.role === 'bride') || null;
      const groomProfile = onbRes.rows.find(r => r.role === 'groom') || null;
      project.onboarding_profiles = {
        bride: brideProfile,
        groom: groomProfile,
        isFullyCompleted: Boolean(brideProfile?.is_completed && groomProfile?.is_completed)
      };
    } catch (onbErr) {
      req.log.error('Failed to fetch onboarding profiles for project:', onbErr);
      project.onboarding_profiles = null;
    }

    // Events
    const eventsRes = await pool.query(
      `SELECT * FROM project_events WHERE project_id = $1 AND (status IS NULL OR status = 'active') ORDER BY event_date ASC, created_at ASC`,
      [actualProjectId]
    )
    const sortedEvents = sortProjectEvents(eventsRes.rows)

    // Agreed team per event (resolved from active non-superseded quote -> operational_roles)
    let operationalRoles = []
    let eventsWithAgreed = sortedEvents
    let resolvedAgreedMap = null
    try {
      const { getAgreedTeamByEvent } = require('../utils/getAgreedTeamByEvent')
      const { agreedByEventId, operationalRoles: opRoles } = await getAgreedTeamByEvent(project, sortedEvents, pool)
      resolvedAgreedMap = agreedByEventId
      operationalRoles = opRoles
      eventsWithAgreed = sortedEvents.map(ev => ({
        ...ev,
        agreed_team: agreedByEventId.has(ev.id) ? agreedByEventId.get(ev.id) : null
      }))
    } catch (agreedErr) {
      req.log.error('Failed to resolve agreed team for project:', agreedErr)
    }

    // Team assignments (grouped by event)
    const eventIds = sortedEvents.map(e => e.id)
    let teamAssignments = []
    if (eventIds.length > 0) {
      const teamRes = await pool.query(
        `SELECT pta.*, u.name AS user_name, u.nickname AS user_nickname
         FROM project_team_assignments pta
         JOIN users u ON u.id = pta.user_id
         WHERE pta.project_event_id = ANY($1::uuid[])
         ORDER BY pta.created_at ASC`,
        [eventIds]
      )
      teamAssignments = sortTeamRoles(teamRes.rows, r => r.role)
    }

    // Deliverables
    const delRes = await pool.query(
      `SELECT * FROM project_deliverables WHERE project_id = $1 ORDER BY created_at ASC`,
      [actualProjectId]
    )

    // Checklist
    const checkRes = await pool.query(
      `SELECT * FROM project_checklist WHERE project_id = $1 ORDER BY phase ASC, created_at ASC`,
      [actualProjectId]
    )

    // Invoice
    const invoiceRes = await pool.query(
      `SELECT i.*, 
        (SELECT json_agg(ili.*) FROM invoice_line_items ili WHERE ili.invoice_id = i.id) as line_items,
        (SELECT json_agg(ips.* ORDER BY ips.step_order) FROM invoice_payment_schedule ips WHERE ips.invoice_id = i.id) as payment_schedule
       FROM invoices i
       WHERE i.project_id = $1`,
      [actualProjectId]
    )

    const invoice = invoiceRes.rows[0] || null
    const signedPricing = await resolveProjectQuotePricing(pool, project, invoice)
    project.signed_pricing = signedPricing

    if (invoice) {
      invoice.signed_pricing = signedPricing
      const agreedTotal = Number(signedPricing?.final_price > 0 ? signedPricing.final_price : (invoice.total_amount || 0))
      if (agreedTotal > 0) {
        if (Math.abs(Number(invoice.total_amount || 0) - agreedTotal) > 1) {
          const paidRes = await pool.query(
            `SELECT COALESCE(SUM(COALESCE(amount, amount_applied, 0)), 0) AS total_paid FROM invoice_payments WHERE invoice_id = $1`,
            [invoice.id]
          ).catch(() => ({ rows: [{ total_paid: 0 }] }))
          const totalPaid = Number(paidRes.rows[0]?.total_paid || 0)
          invoice.total_amount = agreedTotal
          invoice.balance_amount = Math.max(0, agreedTotal - totalPaid)
        }
        if (Array.isArray(invoice.line_items) && signedPricing?.final_price > 0) {
          const liSum = invoice.line_items.reduce((s, li) => s + Number(li.amount || 0) * Number(li.quantity || 1), 0)
          if (Math.abs(liSum - agreedTotal) > 1) {
            invoice.line_items = buildInvoiceLineItemsFromPricing(signedPricing)
          }
        }
        if (Array.isArray(invoice.payment_schedule) && invoice.payment_schedule.length > 0) {
          const { reconcilePaymentSchedule } = require('../utils/reconcilePaymentSchedule')
          const reconciled = reconcilePaymentSchedule(invoice.payment_schedule, agreedTotal)
          if (reconciled !== invoice.payment_schedule) {
            const oldFirstAmt = Number(invoice.payment_schedule[0]?.amount || 0)
            const newFirstAmt = Number(reconciled[0]?.amount || 0)
            if (Number(invoice.advance_amount || 0) === oldFirstAmt && newFirstAmt > 0) {
              invoice.advance_amount = newFirstAmt
              invoice.balance_amount = Math.max(0, agreedTotal - (invoice.advance_paid ? newFirstAmt : 0))
            }
            invoice.payment_schedule = reconciled
          }
        }
      }
    }

    // Pre-calls (cluster-based 15-day readiness)
    let preCalls = []
    try {
      preCalls = await getEnrichedProjectPreCalls(project, eventsWithAgreed, teamAssignments, resolvedAgreedMap, pool)
    } catch (pcErr) {
      req.log.error('Failed to load project pre-calls:', pcErr)
    }

    return {
      success: true,
      data: {
        project,
        events: eventsWithAgreed,
        team_assignments: teamAssignments,
        operational_roles: operationalRoles,
        deliverables: delRes.rows,
        checklist: checkRes.rows,
        pre_calls: preCalls,
        invoice,
      }
    }
  })

  /* ===================== UPDATE PROJECT ===================== */

  api.patch('/projects/:id', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params

    if (!(await canEditProject(auth, id))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }
    const {
      status, notes, project_manager_id, creative_director_id, slug, passcode,
      city, start_date, end_date,
      bride_name, groom_name,
      bride_phone_primary, bride_phone_secondary, bride_email, bride_instagram,
      groom_phone_primary, groom_phone_secondary, groom_email, groom_instagram
    } = req.body || {}

    // Resolve actual project id first (can be UUID or slug)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    let projectRowRes;
    if (uuidRegex.test(id)) {
      projectRowRes = await pool.query('SELECT id, lead_id, creative_director_id FROM projects WHERE id = $1', [id])
    } else {
      projectRowRes = await pool.query('SELECT id, lead_id, creative_director_id FROM projects WHERE slug = $1', [id])
    }
    if (!projectRowRes.rows.length) {
      return reply.code(404).send({ error: 'Project not found' })
    }
    const actualProjectId = projectRowRes.rows[0].id
    const leadId = projectRowRes.rows[0].lead_id
    const previousCreativeDirectorId = projectRowRes.rows[0].creative_director_id || null

    const validStatuses = ['upcoming', 'ongoing', 'completed', 'archived']

    // 1. Update Lead Profile details if present
    const leadSets = []
    const leadParams = []
    const addLeadParam = (val) => { leadParams.push(val); return `$${leadParams.length}` }

    if (bride_name !== undefined) leadSets.push(`bride_name = ${addLeadParam(bride_name || null)}`)
    if (groom_name !== undefined) leadSets.push(`groom_name = ${addLeadParam(groom_name || null)}`)
    if (bride_phone_primary !== undefined) leadSets.push(`bride_phone_primary = ${addLeadParam(bride_phone_primary || null)}`)
    if (bride_phone_secondary !== undefined) leadSets.push(`bride_phone_secondary = ${addLeadParam(bride_phone_secondary || null)}`)
    if (bride_email !== undefined) leadSets.push(`bride_email = ${addLeadParam(bride_email || null)}`)
    if (bride_instagram !== undefined) leadSets.push(`bride_instagram = ${addLeadParam(bride_instagram || null)}`)
    if (groom_phone_primary !== undefined) leadSets.push(`groom_phone_primary = ${addLeadParam(groom_phone_primary || null)}`)
    if (groom_phone_secondary !== undefined) leadSets.push(`groom_phone_secondary = ${addLeadParam(groom_phone_secondary || null)}`)
    if (groom_email !== undefined) leadSets.push(`groom_email = ${addLeadParam(groom_email || null)}`)
    if (groom_instagram !== undefined) leadSets.push(`groom_instagram = ${addLeadParam(groom_instagram || null)}`)

    if (leadSets.length > 0) {
      leadParams.push(leadId)
      await pool.query(
        `UPDATE leads SET ${leadSets.join(', ')} WHERE id = $${leadParams.length}`,
        leadParams
      )

      // Synchronize client_onboarding_profiles if present
      if (bride_name !== undefined || bride_phone_primary !== undefined || bride_phone_secondary !== undefined || bride_email !== undefined || bride_instagram !== undefined) {
        await pool.query(
          `UPDATE client_onboarding_profiles
           SET name = COALESCE($1, name),
               phone_primary = COALESCE($2, phone_primary),
               phone_secondary = COALESCE($3, phone_secondary),
               email = COALESCE($4, email),
               instagram = COALESCE($5, instagram),
               updated_at = NOW()
           WHERE project_id = $6 AND role = 'bride'`,
          [
            bride_name !== undefined ? (bride_name || null) : null,
            bride_phone_primary !== undefined ? (bride_phone_primary || null) : null,
            bride_phone_secondary !== undefined ? (bride_phone_secondary || null) : null,
            bride_email !== undefined ? (bride_email || null) : null,
            bride_instagram !== undefined ? (bride_instagram || null) : null,
            actualProjectId
          ]
        )
      }

      if (groom_name !== undefined || groom_phone_primary !== undefined || groom_phone_secondary !== undefined || groom_email !== undefined || groom_instagram !== undefined) {
        await pool.query(
          `UPDATE client_onboarding_profiles
           SET name = COALESCE($1, name),
               phone_primary = COALESCE($2, phone_primary),
               phone_secondary = COALESCE($3, phone_secondary),
               email = COALESCE($4, email),
               instagram = COALESCE($5, instagram),
               updated_at = NOW()
           WHERE project_id = $6 AND role = 'groom'`,
          [
            groom_name !== undefined ? (groom_name || null) : null,
            groom_phone_primary !== undefined ? (groom_phone_primary || null) : null,
            groom_phone_secondary !== undefined ? (groom_phone_secondary || null) : null,
            groom_email !== undefined ? (groom_email || null) : null,
            groom_instagram !== undefined ? (groom_instagram || null) : null,
            actualProjectId
          ]
        )
      }
    }

    // 2. Build dynamic SET clause for Projects table
    const sets = []
    const params = []
    const addParam = (value) => { params.push(value); return `$${params.length}` }

    if (status !== undefined) {
      if (!validStatuses.includes(status)) {
        return reply.code(400).send({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` })
      }
      sets.push(`status = ${addParam(status)}`)
    }
    if (notes !== undefined) {
      sets.push(`notes = ${addParam(notes)}`)
    }
    if (project_manager_id !== undefined) {
      sets.push(`project_manager_id = ${addParam(project_manager_id)}`)
    }
    if (creative_director_id !== undefined) {
      const cdVal = creative_director_id === null || creative_director_id === '' ? null : Number(creative_director_id)
      if (cdVal !== null && (!Number.isInteger(cdVal) || cdVal <= 0)) {
        return reply.code(400).send({ error: 'Invalid creative_director_id' })
      }
      sets.push(`creative_director_id = ${addParam(cdVal)}`)
    }
    if (city !== undefined) {
      sets.push(`city = ${addParam(city)}`)
    }
    if (start_date !== undefined) {
      sets.push(`start_date = ${addParam(start_date || null)}`)
    }
    if (end_date !== undefined) {
      sets.push(`end_date = ${addParam(end_date || null)}`)
    }
    if (slug !== undefined) {
      const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9\-]/g, '').trim()
      if (!cleanSlug) {
        return reply.code(400).send({ error: 'Slug cannot be empty' })
      }
      const RESERVED_SLUGS = [
        'login', 'logout', 'leads', 'projects', 'admin', 'api', 'approvals',
        'insights', 'sales', 'vendor', 'privacy', 'terms', 'refund',
        'follow-ups', 'contact', 'fb-ads', 'proposalanalytics', 'proforma', 'me'
      ]
      if (RESERVED_SLUGS.includes(cleanSlug)) {
        return reply.code(400).send({ error: 'This URL is reserved and cannot be used.' })
      }
      const checkRes = await pool.query(
        `SELECT id FROM projects WHERE slug = $1 AND id <> $2`,
        [cleanSlug, actualProjectId]
      )
      if (checkRes.rows.length > 0) {
        return reply.code(400).send({ error: 'This URL is already in use by another client.' })
      }
      sets.push(`slug = ${addParam(cleanSlug)}`)
    }
    if (passcode !== undefined) {
      const cleanPasscode = passcode.trim()
      if (!cleanPasscode) {
        return reply.code(400).send({ error: 'Passcode cannot be empty' })
      }
      sets.push(`passcode = ${addParam(cleanPasscode)}`)
    }

    // Auto-update project name if bride or groom names changed
    if (bride_name !== undefined || groom_name !== undefined) {
      // Get latest names
      const leadRes = await pool.query('SELECT name, bride_name, groom_name FROM leads WHERE id = $1', [leadId])
      const { bride_name: bName, groom_name: gName, name: lName } = leadRes.rows[0]
      let newProjName = ''
      if (bName && gName) {
        newProjName = `${bName.trim().split(' ')[0]} & ${gName.trim().split(' ')[0]}`
      } else if (bName) {
        newProjName = bName.trim()
      } else if (gName) {
        newProjName = gName.trim()
      } else {
        newProjName = lName || 'Workspace'
      }
      sets.push(`name = ${addParam(newProjName)}`)
    }

    if (sets.length === 0 && leadSets.length === 0) {
      return reply.code(400).send({ error: 'No fields to update' })
    }

    let updatedProject = null
    if (sets.length > 0) {
      params.push(actualProjectId)
      const r = await pool.query(
        `UPDATE projects SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
        params
      )
      updatedProject = r.rows[0]

      if (creative_director_id !== undefined) {
        await syncPreCallAssigneeFromCreativeDirector(
          actualProjectId,
          previousCreativeDirectorId,
          updatedProject.creative_director_id || null,
          pool
        ).catch(err => req.log.error('Failed to sync pre-call assignee from creative director:', err))
      }

      // Sync the new slug and qr token to the gallery_events table if a slug was updated
      if (slug !== undefined) {
        try {
          const { prisma } = require('../modules/quotation/prisma');
          const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9\-]/g, '').trim();
          await prisma.galleryEvent.updateMany({
            where: { projectId: actualProjectId },
            data: {
              slug: cleanSlug,
              qrToken: `${cleanSlug}_qr`
            }
          });
          console.log(`[projects] Synced new slug "${cleanSlug}" to gallery_events for project ${actualProjectId}`);
        } catch (err) {
          console.error(`[projects] Failed to sync slug to gallery_events:`, err);
        }
      }
    } else {
      const r = await pool.query('SELECT * FROM projects WHERE id = $1', [actualProjectId])
      updatedProject = r.rows[0]
    }

    // Reset invoice client verification status on any project changes
    await pool.query('UPDATE invoices SET is_verified = false WHERE project_id = $1', [actualProjectId])

    console.log(`[projects] Updated project ${actualProjectId}`)
    return { success: true, data: updatedProject }
  })

  /* ===================== PROJECT EVENT CRUD ===================== */

  // POST /projects/:id/events
  api.post('/projects/:id/events', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params

    if (!(await canEditProject(auth, id))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const { event_type, event_date, pax, venue, venue_address, start_time, end_time, slot, notes } = req.body || {}

    // Resolve actual project ID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    let projectRowRes;
    if (uuidRegex.test(id)) {
      projectRowRes = await pool.query('SELECT id FROM projects WHERE id = $1', [id])
    } else {
      projectRowRes = await pool.query('SELECT id FROM projects WHERE slug = $1', [id])
    }
    if (!projectRowRes.rows.length) {
      return reply.code(404).send({ error: 'Project not found' })
    }
    const actualProjectId = projectRowRes.rows[0].id

    const r = await pool.query(
      `INSERT INTO project_events (project_id, event_type, event_date, pax, venue, venue_address, start_time, end_time, slot, notes, is_verified)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false) RETURNING *`,
      [actualProjectId, event_type, event_date || null, pax ? Number(pax) : null, venue, venue_address, start_time, end_time, slot, notes]
    )

    // Reset invoice verification
    await pool.query('UPDATE invoices SET is_verified = false WHERE project_id = $1', [actualProjectId])
    await syncProjectPreCalls(actualProjectId).catch(err => req.log.error('Failed to sync pre-calls after event create:', err))

    return { success: true, data: r.rows[0] }
  })

  // PUT /projects/events/:eventId
  api.put('/projects/events/:eventId', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { eventId } = req.params

    if (!(await canEditProjectEvent(auth, eventId))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const { event_type, event_date, pax, venue, venue_address, start_time, end_time, slot, notes } = req.body || {}

    const r = await pool.query(
      `UPDATE project_events
       SET event_type = $1, event_date = $2, pax = $3, venue = $4, venue_address = $5, start_time = $6, end_time = $7, slot = $8, notes = $9, is_verified = false
       WHERE id = $10 RETURNING *`,
      [event_type, event_date || null, pax ? Number(pax) : null, venue, venue_address, start_time, end_time, slot, notes, eventId]
    )

    if (r.rows.length === 0) {
      return reply.code(404).send({ error: 'Event not found' })
    }

    const projectId = r.rows[0].project_id
    // Reset invoice verification
    await pool.query('UPDATE invoices SET is_verified = false WHERE project_id = $1', [projectId])
    await syncProjectPreCalls(projectId).catch(err => req.log.error('Failed to sync pre-calls after event update:', err))

    return { success: true, data: r.rows[0] }
  })

  // DELETE /projects/events/:eventId
  api.delete('/projects/events/:eventId', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { eventId } = req.params

    if (!(await canEditProjectEvent(auth, eventId))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const getProj = await pool.query('SELECT project_id FROM project_events WHERE id = $1', [eventId])
    if (getProj.rows.length === 0) {
      return reply.code(404).send({ error: 'Event not found' })
    }
    const projectId = getProj.rows[0].project_id

    // Soft-delete to preserve questionnaire data and team logs
    await pool.query(
      `UPDATE project_events SET status = 'cancelled', cancellation_reason = 'Deleted by user from project page' WHERE id = $1`,
      [eventId]
    )

    // Reset invoice verification
    await pool.query('UPDATE invoices SET is_verified = false WHERE project_id = $1', [projectId])
    await syncProjectPreCalls(projectId).catch(err => req.log.error('Failed to sync pre-calls after event delete:', err))

    return { success: true }
  })

  /* ===================== ASSIGN TEAM MEMBER ===================== */

  api.post('/projects/events/:eventId/assign', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { eventId } = req.params

    if (!(await canEditProjectEvent(auth, eventId))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const { user_id, role, call_time, wrap_time, notes } = req.body || {}

    if (!user_id || !role) {
      return reply.code(400).send({ error: 'user_id and role are required' })
    }

    // Verify event + parent project
    const evCheck = await pool.query(
      `SELECT pe.id, pe.project_id, pe.lead_event_id, pe.event_type, pe.event_date,
              p.lead_id, p.quote_group_id, p.quote_version_id
       FROM project_events pe
       JOIN projects p ON p.id = pe.project_id
       WHERE pe.id = $1`,
      [eventId]
    )
    if (!evCheck.rows.length) {
      return reply.code(404).send({ error: 'Project event not found' })
    }
    const evRow = evCheck.rows[0]
    const projectStub = {
      id: evRow.project_id,
      lead_id: evRow.lead_id,
      quote_group_id: evRow.quote_group_id,
      quote_version_id: evRow.quote_version_id,
    }

    const { getAgreedTeamByEvent } = require('../utils/getAgreedTeamByEvent')
    const { agreedByEventId, operationalRoles } = await getAgreedTeamByEvent(projectStub, [evRow], pool)
    const agreedTeam = agreedByEventId.get(evRow.id) ?? null
    const requestedRole = String(role).trim()
    let canonicalRole = requestedRole

    if (Array.isArray(agreedTeam)) {
      const agreedEntry = agreedTeam.find(a => a.role.toLowerCase() === requestedRole.toLowerCase())
      if (!agreedEntry) {
        return reply.code(400).send({ error: `Role "${requestedRole}" is not in the agreed team for this event.` })
      }
      canonicalRole = agreedEntry.role

      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM project_team_assignments WHERE project_event_id = $1 AND LOWER(role) = LOWER($2)`,
        [eventId, canonicalRole]
      )
      const currentCount = countRes.rows[0]?.cnt || 0
      if (currentCount >= agreedEntry.quantity) {
        return reply.code(400).send({ error: `All ${agreedEntry.quantity} agreed slot(s) for "${canonicalRole}" are already assigned.` })
      }
    } else {
      const legacyRoles = ['photographer', 'cinematographer', 'drone', 'editor', 'album_designer']
      const opMatch = operationalRoles.find(r => r.name.toLowerCase() === requestedRole.toLowerCase())
      if (opMatch) {
        canonicalRole = opMatch.name
      } else if (!legacyRoles.includes(requestedRole)) {
        return reply.code(400).send({ error: `Invalid role "${requestedRole}".` })
      }
    }

    const r = await pool.query(
      `INSERT INTO project_team_assignments (project_event_id, user_id, role, call_time, wrap_time, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [eventId, user_id, canonicalRole, call_time || null, wrap_time || null, notes || null]
    )

    console.log(`[projects] Assigned user ${user_id} as ${canonicalRole} to event ${eventId}`)
    return { success: true, data: r.rows[0] }
  })

  /* ===================== REMOVE TEAM ASSIGNMENT ===================== */

  api.delete('/projects/events/:eventId/assignments/:assignmentId', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { eventId, assignmentId } = req.params

    if (!(await canEditProjectEvent(auth, eventId))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const r = await pool.query(
      `DELETE FROM project_team_assignments WHERE id = $1 AND project_event_id = $2 RETURNING id`,
      [assignmentId, eventId]
    )

    if (!r.rows.length) {
      return reply.code(404).send({ error: 'Assignment not found' })
    }

    console.log(`[projects] Removed assignment ${assignmentId} from event ${eventId}`)
    return { success: true }
  })

  /* ===================== UPDATE DELIVERABLE ===================== */

  api.patch('/projects/deliverables/:id', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params

    if (!(await canEditDeliverable(auth, id))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const { status, due_date, notes } = req.body || {}

    const validStatuses = ['pending', 'in_progress', 'client_preview', 'revision', 'delivered']

    const sets = []
    const params = []
    const addParam = (value) => { params.push(value); return `$${params.length}` }

    if (status !== undefined) {
      if (!validStatuses.includes(status)) {
        return reply.code(400).send({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` })
      }
      sets.push(`status = ${addParam(status)}`)
    }
    if (due_date !== undefined) {
      sets.push(`due_date = ${addParam(due_date)}`)
    }
    if (notes !== undefined) {
      sets.push(`notes = ${addParam(notes)}`)
    }

    if (sets.length === 0) {
      return reply.code(400).send({ error: 'No fields to update' })
    }

    params.push(id)
    const r = await pool.query(
      `UPDATE project_deliverables SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    )

    if (!r.rows.length) {
      return reply.code(404).send({ error: 'Deliverable not found' })
    }

    console.log(`[projects] Updated deliverable ${id}`)
    return { success: true, data: r.rows[0] }
  })

  /* ===================== UPDATE CHECKLIST ITEM ===================== */

  api.patch('/projects/checklist/:id', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params

    if (!(await canEditChecklist(auth, id))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }
    const { is_completed } = req.body || {}

    if (is_completed === undefined) {
      return reply.code(400).send({ error: 'is_completed is required' })
    }

    const r = await pool.query(
      `UPDATE project_checklist SET is_completed = $1 WHERE id = $2 RETURNING *`,
      [!!is_completed, id]
    )

    if (!r.rows.length) {
      return reply.code(404).send({ error: 'Checklist item not found' })
    }

    console.log(`[projects] Toggled checklist ${id} to ${is_completed}`)
    return { success: true, data: r.rows[0] }
  })

  /* ===================== PRE-CALLS (CLUSTER READINESS) ===================== */

  api.post('/projects/:id/pre-calls/sync', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { id } = req.params
    if (!(await canEditProject(auth, id))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to edit this project.' })
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    const projRes = await pool.query(
      uuidRegex.test(id) ? 'SELECT id FROM projects WHERE id = $1' : 'SELECT id FROM projects WHERE slug = $1 OR name = $1',
      [id]
    )
    if (!projRes.rows.length) {
      return reply.code(404).send({ error: 'Project not found' })
    }

    await syncProjectPreCalls(projRes.rows[0].id)
    return { success: true }
  })

  api.patch('/projects/pre-calls/:preCallId', async (req, reply) => {
    const auth = requireAuth(req, reply)
    if (!auth) return

    const { preCallId } = req.params
    if (!(await canEditPreCall(auth, preCallId))) {
      return reply.code(403).send({ error: 'Access denied: You do not have permission to update this pre-call.' })
    }

    const existingRes = await pool.query(`SELECT * FROM project_pre_calls WHERE id = $1`, [preCallId])
    if (!existingRes.rows.length) {
      return reply.code(404).send({ error: 'Pre-call not found' })
    }
    const existing = existingRes.rows[0]

    const {
      scheduled_at,
      notes,
      status,
      is_precall_done,
      checklist_onboarding_override,
      checklist_questionnaire_override,
      checklist_crew_override,
    } = req.body || {}

    const sets = []
    const params = []
    const addParam = (val) => { params.push(val); return `$${params.length}` }

    let nextScheduledAt = existing.scheduled_at
    if (scheduled_at !== undefined) {
      if (scheduled_at === null || scheduled_at === '') {
        nextScheduledAt = null
        sets.push(`scheduled_at = NULL`)
      } else {
        const dt = new Date(scheduled_at)
        if (isNaN(dt.getTime())) {
          return reply.code(400).send({ error: 'Invalid scheduled_at timestamp' })
        }
        nextScheduledAt = dt.toISOString()
        sets.push(`scheduled_at = ${addParam(nextScheduledAt)}`)
      }
    }

    if (notes !== undefined) {
      sets.push(`notes = ${addParam(notes ? String(notes) : null)}`)
    }

    const parseOverride = (val) => (val === null ? null : typeof val === 'boolean' ? val : Boolean(val))
    if (checklist_onboarding_override !== undefined) {
      sets.push(`checklist_onboarding_override = ${addParam(parseOverride(checklist_onboarding_override))}`)
    }
    if (checklist_questionnaire_override !== undefined) {
      sets.push(`checklist_questionnaire_override = ${addParam(parseOverride(checklist_questionnaire_override))}`)
    }
    if (checklist_crew_override !== undefined) {
      sets.push(`checklist_crew_override = ${addParam(parseOverride(checklist_crew_override))}`)
    }

    let nextDone = existing.is_precall_done
    const validStatuses = ['needs_scheduling', 'scheduled', 'completed']
    if (status !== undefined && !validStatuses.includes(status)) {
      return reply.code(400).send({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` })
    }

    if (is_precall_done !== undefined) {
      nextDone = Boolean(is_precall_done)
    } else if (status !== undefined) {
      nextDone = status === 'completed'
    }

    if (is_precall_done !== undefined || (status !== undefined && (status === 'completed') !== Boolean(existing.is_precall_done))) {
      sets.push(`is_precall_done = ${addParam(nextDone)}`)
      if (nextDone) {
        sets.push(`completed_at = NOW()`)
        sets.push(`completed_by = ${addParam(auth.sub || null)}`)
      } else {
        sets.push(`completed_at = NULL`)
        sets.push(`completed_by = NULL`)
      }
    }

    if (status !== undefined) {
      const effectiveStatus = nextDone ? 'completed' : status
      sets.push(`status = ${addParam(effectiveStatus)}`)
    } else if (is_precall_done !== undefined || scheduled_at !== undefined) {
      const derivedStatus = nextDone ? 'completed' : nextScheduledAt ? 'scheduled' : 'needs_scheduling'
      sets.push(`status = ${addParam(derivedStatus)}`)
    }

    if (sets.length === 0) {
      return reply.code(400).send({ error: 'No fields to update' })
    }

    sets.push(`updated_at = NOW()`)
    params.push(preCallId)

    const upd = await pool.query(
      `UPDATE project_pre_calls SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    )

    return { success: true, data: upd.rows[0] }
  })

  /* ===================== DELETE PROJECT (ADMIN ONLY) ===================== */

  api.delete('/projects/:id', async (req, reply) => {
    const auth = requireAdmin(req, reply)
    if (!auth) return

    const { id } = req.params

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    let projectRowRes;
    if (uuidRegex.test(id)) {
      projectRowRes = await pool.query('SELECT id, name FROM projects WHERE id = $1', [id])
    } else {
      projectRowRes = await pool.query('SELECT id, name FROM projects WHERE slug = $1', [id])
    }
    if (!projectRowRes.rows.length) {
      return reply.code(404).send({ error: 'Project not found' })
    }
    const actualProjectId = projectRowRes.rows[0].id

    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      // Check invoices
      const invCheck = await client.query('SELECT id FROM invoices WHERE project_id = $1 LIMIT 1', [actualProjectId])
      if (invCheck.rows.length > 0) {
        await client.query('ROLLBACK')
        return reply.code(400).send({ error: 'Cannot delete project with associated invoices. Delete or unlink invoices first.' })
      }

      // Unlink gallery_events project_id
      try {
        const { prisma } = require('../modules/quotation/prisma')
        await prisma.galleryEvent.updateMany({
          where: { projectId: actualProjectId },
          data: { projectId: null }
        })
      } catch (err) {
        console.error('[projects] Error unlinking galleries:', err)
      }

      // Cleanup project tables — explicitly remove questionnaire schedules first so admin project deletion succeeds cleanly without trigger conflict
      await client.query('DELETE FROM questionnaire_schedules WHERE project_id = $1', [actualProjectId]).catch(() => {})
      await client.query(
        `DELETE FROM project_team_assignments 
         WHERE project_event_id IN (SELECT id FROM project_events WHERE project_id = $1)`,
        [actualProjectId]
      )
      await client.query('DELETE FROM project_events WHERE project_id = $1', [actualProjectId])
      await client.query('DELETE FROM project_pre_calls WHERE project_id = $1', [actualProjectId])
      await client.query('DELETE FROM project_deliverables WHERE project_id = $1', [actualProjectId])
      await client.query('DELETE FROM project_checklist WHERE project_id = $1', [actualProjectId])
      await client.query('DELETE FROM projects WHERE id = $1', [actualProjectId])

      await client.query('COMMIT')

      console.log(`[projects] Admin ${auth.sub} deleted project ${actualProjectId}`)
      return { success: true, message: 'Project deleted successfully' }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      console.error('[projects] Failed to delete project:', err)
      return reply.code(500).send({ error: 'Failed to delete project' })
    } finally {
      client.release()
    }
  })

}

const crypto = require('crypto')
const repo = require('./quotation.repository')
const { QuoteStatus, PricingItemType, NegotiationType } = require('./quotation.types')
const { pool } = require('../../db')
const { sortProjectEvents } = require('../../utils/sortEvents')
const { sortTeamRoles } = require('../../utils/sortTeamRoles')
const { resolveQuotePricing } = require('../../utils/quotePricing')
const { GoogleGenerativeAI } = require('@google/generative-ai')

const apiKey = process.env.GEMINI_API_KEY
let genAI = null
if (apiKey) {
  try {
    genAI = new GoogleGenerativeAI(apiKey)
    console.log('✅ MistyAI: Gemini client initialized in quotation service')
  } catch (err) {
    console.error('❌ Failed to initialize Gemini for quotation service:', err)
  }
}

const toNumber = (value) => (value === null || value === undefined ? null : Number(value))

const throwHttp = (statusCode, message, code) => {
  const err = new Error(message)
  err.statusCode = statusCode
  if (code) err.code = code
  throw err
}

const assertAdminAuth = (auth, message = 'Only administrators can perform this action') => {
  const roles = Array.isArray(auth?.roles) ? auth.roles : auth?.role ? [auth.role] : []
  if (!auth || !roles.includes('admin')) {
    throwHttp(403, message)
  }
}

const getEffectivePrice = (version) => {
  const override = toNumber(version.salesOverridePrice)
  if (override !== null && !Number.isNaN(override)) return override
  const calc = toNumber(version.calculatedPrice)
  return calc ?? 0
}

const computeApprovalHash = (draft) => {
  if (!draft) return ''
  const items = (draft.pricingItems || []).map(i => `${i.itemType}_${i.catalogId}_${i.quantity || 1}_${i.unitPrice || 0}_${i.eventId || ''}`).sort().join('|')
  const mode = draft.pricingMode || 'TIERED'
  const modeData = mode === 'SINGLE' ? (draft.selectedTierId || 'default') : 'tiered'
  const tiers = (draft.tiers || []).map(t => `${t.id}_${t.price}_${t.overridePrice || 0}_${t.discountedPrice || 0}`).sort().join('|')
  return crypto.createHash('md5').update(`${items}::${modeData}::${tiers}`).digest('hex')
}

const getProposalClientName = (json, quoteGroup) => {
  const draft = json?.draftDataJson || json?.draftData || json || {}
  const hero = draft.hero || {}
  const bride = (hero.brideName || hero.bride_name || draft.brideName || draft.bride_name || '').trim()
  const groom = (hero.groomName || hero.groom_name || draft.groomName || draft.groom_name || '').trim()
  const cNames = (hero.coupleNames || hero.couple_names || draft.coupleNames || draft.couple_names || '').trim()
  const leadTitle = quoteGroup?.title ? quoteGroup.title.split('-')[0].trim() : ''
  let clientName = cNames || (bride && groom ? `${bride} & ${groom}` : leadTitle)
  if (!clientName || clientName === 'Quote' || clientName === 'Proposal') clientName = 'a client'
  return clientName
}

const getAssignedUserTarget = async (leadId) => {
  if (!leadId) return { roleTarget: 'sales' }
  try {
    const r = await pool.query('SELECT assigned_user_id FROM leads WHERE id=$1', [leadId])
    if (r.rows[0]?.assigned_user_id) {
      return { userId: r.rows[0].assigned_user_id }
    }
  } catch (err) {}
  return { roleTarget: 'sales' }
}

/**
 * Check every tier independently.
 * For each tier the client-facing price is: discountedPrice → overridePrice → system price.
 * If ANY tier's client price is more than 10% below its own system price → needs admin.
 * Returns { meetsAutoApprove, details[] } for notification context.
 */
const checkTierAutoApproval = (version) => {
  const draft = version.draftDataJson || {};
  const tiers = draft.tiers || [];
  const mode = draft.pricingMode || 'TIERED';

  // No tiers at all → fall back to simple override vs calculated check
  if (tiers.length === 0) {
    const calculated = toNumber(version.calculatedPrice) ?? 0;
    const effective = getEffectivePrice(version);
    if (calculated <= 0) return { meetsAutoApprove: false, details: [{ tier: 'Quote', system: calculated, client: effective, pct: 100 }] };
    const pct = ((calculated - effective) / calculated) * 100;
    return { meetsAutoApprove: pct <= 10, details: [{ tier: 'Quote', system: calculated, client: effective, pct: Math.round(pct * 10) / 10 }] };
  }

  // In SINGLE mode, only check the selected tier
  const tiersToCheck = mode === 'SINGLE'
    ? [tiers.find(t => t.id === draft.selectedTierId) || tiers[0]].filter(Boolean)
    : tiers;

  const details = [];
  let meetsAutoApprove = true;

  for (const t of tiersToCheck) {
    const systemPrice = toNumber(t.price) ?? 0;
    if (systemPrice <= 0) { meetsAutoApprove = false; continue; }

    // Client-facing price: discountedPrice takes priority, then overridePrice, then system price
    const clientPrice = toNumber(t.discountedPrice) ?? toNumber(t.overridePrice) ?? systemPrice;
    const discountPct = ((systemPrice - clientPrice) / systemPrice) * 100;

    details.push({ tier: t.name || t.id, system: systemPrice, client: clientPrice, pct: Math.round(discountPct * 10) / 10 });

    if (clientPrice < systemPrice * 0.90) {
      meetsAutoApprove = false;
    }
  }

  return { meetsAutoApprove, details };
}

const toJson = (value) => {
  if (!value) return null
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  return value
}

const matchNumericCondition = (value, condition) => {
  const num = Number(value || 0)
  if (condition === null || condition === undefined) return true
  if (typeof condition === 'number') return num === condition
  if (typeof condition === 'string' && condition.trim() !== '') {
    const parsed = Number(condition)
    if (!Number.isNaN(parsed)) return num === parsed
  }
  if (typeof condition === 'object') {
    const op = condition.op || condition.operator
    if (op && condition.value !== undefined) {
      const target = Number(condition.value)
      if (Number.isNaN(target)) return false
      if (op === '>' || op === 'gt') return num > target
      if (op === '>=' || op === 'gte') return num >= target
      if (op === '<' || op === 'lt') return num < target
      if (op === '<=' || op === 'lte') return num <= target
      return num === target
    }
    const min = condition.min ?? condition.gte
    const max = condition.max ?? condition.lte
    if (min !== undefined && num < Number(min)) return false
    if (max !== undefined && num > Number(max)) return false
    return true
  }
  return false
}

const matchBooleanCondition = (value, condition) => {
  if (condition === null || condition === undefined) return true
  if (typeof condition === 'boolean') return Boolean(value) === condition
  if (typeof condition === 'string') {
    if (condition.toLowerCase() === 'true') return Boolean(value) === true
    if (condition.toLowerCase() === 'false') return Boolean(value) === false
  }
  return false
}

const ruleMatches = (conditionsJson, context) => {
  const conditions = toJson(conditionsJson)
  if (!conditions) return false

  if (Array.isArray(conditions)) {
    return conditions.every((cond) => {
      if (!cond || typeof cond !== 'object') return false
      const field = cond.field || cond.key
      if (!field) return false
      const value = context[field]
      if (field === 'destination') return matchBooleanCondition(value, cond.value ?? cond)
      return matchNumericCondition(value, cond.value ?? cond)
    })
  }

  if (typeof conditions !== 'object') return false
  for (const [field, cond] of Object.entries(conditions)) {
    const value = context[field]
    if (field === 'destination') {
      if (!matchBooleanCondition(value, cond)) return false
    } else {
      if (!matchNumericCondition(value, cond)) return false
    }
  }
  return true
}

const normalizeDefaultItem = (item) => {
  if (!item) return null
  if (typeof item === 'number') return { catalogId: item, quantity: 1 }
  if (typeof item === 'string') return { name: item, quantity: 1 }
  if (typeof item === 'object') {
    return {
      catalogId: item.catalogId ?? item.catalog_id ?? item.id ?? null,
      name: item.name ?? item.label ?? null,
      quantity: item.quantity ?? item.qty ?? 1,
    }
  }
  return null
}

const resolveDefaults = async (items, resolverById, resolverByName, itemType) => {
  const resolved = []
  for (const raw of items) {
    const normalized = normalizeDefaultItem(raw)
    if (!normalized) continue
    let catalog = null
    if (normalized.catalogId) {
      catalog = await resolverById(normalized.catalogId)
    } else if (normalized.name) {
      catalog = await resolverByName(normalized.name)
    }
    if (!catalog) continue
    resolved.push({
      itemType,
      catalogId: Number(catalog.id),
      quantity: Number(normalized.quantity) || 1,
      unitPrice: Number(catalog.price),
      label: catalog.name,
    })
  }
  return resolved
}

const buildPricingDefaults = async (leadId) => {
  const context = await repo.getLeadRuleContext(leadId)
  if (!context) return null
  const rules = await repo.listActivePricingRules()
  for (const rule of rules) {
    if (!ruleMatches(rule.conditionsJson, context)) continue
    const teamDefaultsRaw = toJson(rule.defaultTeamJson)
    const deliverDefaultsRaw = toJson(rule.defaultDeliverablesJson)
    const teamDefaults = Array.isArray(teamDefaultsRaw) ? teamDefaultsRaw : teamDefaultsRaw?.items || []
    const deliverDefaults = Array.isArray(deliverDefaultsRaw)
      ? deliverDefaultsRaw
      : deliverDefaultsRaw?.items || []
    const teamItems = await resolveDefaults(
      teamDefaults,
      repo.getTeamRoleById,
      repo.findTeamRoleByName,
      PricingItemType.TEAM_ROLE
    )
    const deliverItems = await resolveDefaults(
      deliverDefaults,
      repo.getDeliverableById,
      repo.findDeliverableByName,
      PricingItemType.DELIVERABLE
    )
    const deliverDraft = deliverItems.map((item) => ({
      label: item.label,
      description: '',
    }))
    return {
      pricingItems: [...sortTeamRoles(teamItems, (i) => i.label), ...deliverItems],
      deliverables: deliverDraft,
    }
  }
  return null
}

const applyDefaultsToDraft = (draftDataJson, defaults) => {
  if (!defaults) return draftDataJson ?? null
  const base = draftDataJson && typeof draftDataJson === 'object' ? { ...draftDataJson } : {}
  const hasPricing = Array.isArray(base.pricingItems) && base.pricingItems.length > 0
  const hasDeliverables = Array.isArray(base.deliverables) && base.deliverables.length > 0
  if (!hasPricing) base.pricingItems = defaults.pricingItems
  if (!hasDeliverables) base.deliverables = defaults.deliverables
  return base
}

const syncLeadFromDraft = async (fullVersion, draftData) => {
  const leadId = fullVersion?.quoteGroup?.leadId
  if (!leadId) return

  let amountQuoted = null
  let discountedAmount = null

  if (draftData && draftData.tiers) {
    const tiers = draftData.tiers
    const mode = draftData.pricingMode || 'TIERED'
    if (mode === 'SINGLE') {
      const activeTierId = draftData.selectedTierId || tiers[0]?.id
      const t = tiers.find((x) => x.id === activeTierId) || tiers[0]
      if (t) {
        amountQuoted = t.overridePrice ?? t.price
        discountedAmount = t.discountedPrice ?? null
      }
    } else {
      const sigTier = tiers.find((x) => String(x.name).toLowerCase().includes('signature')) || tiers.find((x) => x.isPopular) || tiers[1] || tiers[0]
      if (sigTier) {
        amountQuoted = sigTier.overridePrice ?? sigTier.price
        discountedAmount = sigTier.discountedPrice ?? null
      }
    }
  }

  if (amountQuoted != null) {
    await repo.syncLeadPricing(leadId, amountQuoted, discountedAmount).catch(() => {})
  }
}

const getAcceptedQuoteGroupIdForLead = async (leadId) => {
  if (!leadId) return null
  const r = await pool.query(
    `SELECT qg.id
     FROM quote_versions qv
     JOIN quote_groups qg ON qg.id = qv.quote_group_id
     WHERE qg.lead_id = $1 AND qv.status = 'ACCEPTED'
     ORDER BY qv.id DESC
     LIMIT 1`,
    [Number(leadId)]
  )
  return r.rows[0]?.id || null
}

const assertNoOtherAcceptedGroup = async (leadId, currentGroupId = null) => {
  const acceptedGroupId = await getAcceptedQuoteGroupIdForLead(leadId)
  if (acceptedGroupId && (!currentGroupId || Number(acceptedGroupId) !== Number(currentGroupId))) {
    throwHttp(400, 'Another quote group is already accepted for this lead.')
  }
}

const assertLatestEditable = (version) => {
  if (!version) throwHttp(404, 'Quote version not found')
  if (!version.isLatest) throwHttp(400, 'Only latest version is editable')
  if (
    [QuoteStatus.SENT, QuoteStatus.ACCEPTED, QuoteStatus.REJECTED, QuoteStatus.EXPIRED, 'ADVANCE_AWAITING'].includes(
      version.status
    )
  ) {
    throwHttp(400, 'Sent quotes are immutable')
  }
}

const createQuoteGroup = async ({ leadId, title, brideName, groomName }) => {
  await assertNoOtherAcceptedGroup(leadId)
  const lead = await repo.getLeadBrideGroom(leadId)
  if (!lead) throwHttp(404, 'Lead not found')

  const effectiveBride = String(brideName ?? lead.bride_name ?? '').trim()
  const effectiveGroom = String(groomName ?? lead.groom_name ?? '').trim()

  if (!effectiveBride || !effectiveGroom) {
    throwHttp(400, 'Both Bride name and Groom name are required to create a quote', 'BRIDE_GROOM_REQUIRED')
  }

  if (
    effectiveBride !== (lead.bride_name || '').trim() ||
    effectiveGroom !== (lead.groom_name || '').trim()
  ) {
    await repo.updateLeadNames(leadId, effectiveBride, effectiveGroom)
  }

  return repo.createQuoteGroup(leadId, title)
}

const updateQuoteGroup = async (groupId, payload) => {
  const group = await repo.getQuoteGroupById(groupId)
  if (!group) throwHttp(404, 'Quote group not found')
  return repo.updateQuoteGroup(groupId, { title: payload.title })
}

const listQuoteGroups = async (leadId, pagination) => {
  return repo.listQuoteGroupsByLead(leadId, pagination)
}

const deleteQuoteGroup = async (groupId) => {
  return repo.deleteQuoteGroup(groupId)
}

const createQuoteVersion = async (groupId, payload) => {
  const group = await repo.getQuoteGroupById(groupId)
  if (!group) throwHttp(404, 'Quote group not found')
  if (group.leadId) {
    await assertNoOtherAcceptedGroup(group.leadId, groupId)
  }

  if (group.leadId) {
    const lead = await repo.getLeadBrideGroom(group.leadId)
    if (!lead || !lead.bride_name?.trim() || !lead.groom_name?.trim()) {
      throwHttp(400, 'Both Bride name and Groom name are required to create a quote', 'BRIDE_GROOM_REQUIRED')
    }
  }

  const latest = await repo.getLatestQuoteVersion(groupId)
  const status = payload.status || QuoteStatus.DRAFT

  // Use previous draft data as base if and only if no payload data provided
  let draftDataJson = payload.draftDataJson || latest?.draftDataJson || null

  // If this quote belongs to a lead/group with an active project, initialize events from live project_events
  if (!payload.draftDataJson) {
    try {
      const projRes = await pool.query(
        `SELECT id FROM projects WHERE lead_id = $1 OR quote_group_id = $2 ORDER BY created_at DESC LIMIT 1`,
        [group.leadId, groupId]
      )
      if (projRes.rows.length > 0) {
        const projectId = projRes.rows[0].id
        const peRes = await pool.query(
          `SELECT id, lead_event_id, event_type, event_date, pax, venue, venue_address, start_time, end_time, slot, notes
           FROM project_events
           WHERE project_id = $1 AND (status IS NULL OR status = 'active')
           ORDER BY event_date ASC, created_at ASC`,
          [projectId]
        )
        if (peRes.rows.length > 0) {
          const formatLocalYMD = (dateVal) => {
            if (!dateVal) return ''
            const d = new Date(dateVal)
            if (isNaN(d.getTime())) return ''
            const y = d.getFullYear()
            const m = String(d.getMonth() + 1).padStart(2, '0')
            const day = String(d.getDate()).padStart(2, '0')
            return `${y}-${m}-${day}`
          }

          const cleanEventName = (str) => {
            if (!str) return ''
            return String(str).replace(/^[^']+'s\s*/i, '').replace(/\s*\([^)]*\)/g, '').trim().toLowerCase()
          }

          const prevEvents = Array.isArray(latest?.draftDataJson?.events) ? latest.draftDataJson.events : []
          const sortedProjectEvents = sortProjectEvents(peRes.rows)

          const liveEvents = sortedProjectEvents.map(pe => {
            const prevMatch = prevEvents.find(p =>
              (p.project_event_id && p.project_event_id === pe.id) ||
              (p.id && p.id === pe.id) ||
              (p.lead_event_id && pe.lead_event_id && Number(p.lead_event_id) === Number(pe.lead_event_id)) ||
              (cleanEventName(p.name || p.event_type || p.originalType) && cleanEventName(p.name || p.event_type || p.originalType) === cleanEventName(pe.event_type))
            )

            const eventDraftId = prevMatch?.id || pe.id

            return {
              id: eventDraftId,
              project_event_id: pe.id,
              lead_event_id: pe.lead_event_id || (prevMatch?.lead_event_id ? Number(prevMatch.lead_event_id) : null),
              name: pe.event_type || prevMatch?.name || 'Event',
              originalType: prevMatch?.originalType || pe.event_type,
              date: pe.event_date ? formatLocalYMD(pe.event_date) : (prevMatch?.date || ''),
              event_date: pe.event_date ? formatLocalYMD(pe.event_date) : (prevMatch?.event_date || ''),
              venue: pe.venue || prevMatch?.venue || '',
              venueAddress: pe.venue_address || prevMatch?.venueAddress || '',
              location: pe.venue || pe.venue_address || prevMatch?.location || '',
              pax: pe.pax || prevMatch?.pax || '',
              start_time: pe.start_time || prevMatch?.start_time || '',
              end_time: pe.end_time || prevMatch?.end_time || '',
              time: pe.start_time && pe.end_time
                ? `${pe.start_time} - ${pe.end_time}`
                : (pe.start_time || prevMatch?.time || ''),
              slot: pe.slot || prevMatch?.slot || null,
              notes: pe.notes || prevMatch?.notes || '',
              coverImageUrl: prevMatch?.coverImageUrl || ''
            }
          })

          draftDataJson = {
            ...(draftDataJson || {}),
            events: liveEvents
          }
        }
      }
    } catch (err) {
      console.error('[createQuoteVersion] Failed to prefill from live project events:', err)
    }
  }

  const draftDefaults = await buildPricingDefaults(group.leadId)
  draftDataJson = applyDefaultsToDraft(draftDataJson, draftDefaults)

  // New versions must never inherit a prior version's client signature or payment URL
  if (draftDataJson && typeof draftDataJson === 'object') {
    const cleanedDraft = { ...draftDataJson }
    delete cleanedDraft.signatureName
    delete cleanedDraft.signatureImage
    delete cleanedDraft.signatureImageDark
    delete cleanedDraft.agreementTerms
    delete cleanedDraft.agreementTermsVersion
    delete cleanedDraft.agreementSignedAt
    delete cleanedDraft.paymentUrl
    delete cleanedDraft.paymentLinkAmountPaise
    delete cleanedDraft.paymentLinkTierId
    draftDataJson = cleanedDraft
  }

  const newVersion = await repo.createQuoteVersion(groupId, {
    ...payload,
    status,
    draftDataJson,
    // Pre-fill prices if copying from latest
    calculatedPrice: payload.calculatedPrice ?? latest?.calculatedPrice,
    salesOverridePrice: payload.salesOverridePrice ?? latest?.salesOverridePrice,
    overrideReason: payload.overrideReason ?? latest?.overrideReason,
    targetPrice: payload.targetPrice ?? latest?.targetPrice,
    softDiscountPrice: payload.softDiscountPrice ?? latest?.softDiscountPrice,
    minimumPrice: payload.minimumPrice ?? latest?.minimumPrice,
  })

  // Pre-fill line items if latest exists
  if (latest) {
    await repo.copyPricingItems(latest.id, newVersion.id)
  }

  return newVersion
}

const listQuoteVersions = async (groupId, pagination) => {
  return repo.listQuoteVersions(groupId, pagination)
}

const getQuoteVersion = async (versionId) => {
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  
  // Real-time prune deleted testimonials from draftData for consistent preview
  const activeIds = new Set(await repo.getActiveTestimonialIds())
  if (version.draftDataJson && Array.isArray(version.draftDataJson.testimonials)) {
    version.draftDataJson.testimonials = version.draftDataJson.testimonials.filter(t => t && activeIds.has(Number(t.id)))
  }

  version.expiresAt = version.proposalSnapshots?.[0]?.expiresAt ?? null

  return version
}

const deleteQuoteVersion = async (versionId) => {
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  if (String(version.status).toUpperCase() !== 'DRAFT') throwHttp(400, 'Only draft versions can be deleted')
  return repo.deleteQuoteVersion(versionId)
}

const updateQuoteVersion = async (versionId, payload) => {
  const version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)

  if (payload.salesOverridePrice !== undefined && payload.salesOverridePrice !== null) {
    if (!payload.overrideReason || !String(payload.overrideReason).trim()) {
      throwHttp(400, 'Override reason required when sales override is applied')
    }
  }

  const result = await repo.updateQuoteVersion(versionId, {
    status: version.status,
    salesOverridePrice: payload.salesOverridePrice ?? version.salesOverridePrice,
    overrideReason: payload.overrideReason ?? version.overrideReason,
    targetPrice: payload.targetPrice ?? version.targetPrice,
    softDiscountPrice: payload.softDiscountPrice ?? version.softDiscountPrice,
    minimumPrice: payload.minimumPrice ?? version.minimumPrice,
    draftDataJson: payload.draftDataJson ?? version.draftDataJson,
  })

  // Sync to Leads Table
  if (payload.draftDataJson) {
     await syncLeadFromDraft(version, payload.draftDataJson)
  }

  return result
}

const updateDraft = async (versionId, draftDataJson) => {
  const version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)
  
  await syncLeadFromDraft(version, draftDataJson)
  
  // Strip approval metadata from incoming draft — only the server controls these
  delete draftDataJson.approvalHash
  delete draftDataJson.approvedStatus

  // Preserve any existing client and admin signature data in the saved draft
  const existingDraft = version.draftDataJson || {}
  const PROTECTED_SIGNATURE_FIELDS = [
    'signatureName',
    'signatureImage',
    'signatureImageDark',
    'agreementTerms',
    'agreementTermsVersion',
    'agreementSignedAt',
    'adminSignatureName',
    'adminSignatureImage',
    'adminSignatureImageDark'
  ]
  for (const field of PROTECTED_SIGNATURE_FIELDS) {
    if (existingDraft[field] && !draftDataJson[field]) {
      draftDataJson[field] = existingDraft[field]
    }
  }

  // Preserve the server's approval metadata in the saved draft
  const serverHash = version.draftDataJson?.approvalHash
  const serverApprovedStatus = version.draftDataJson?.approvedStatus

  // Hash check: only run if the server has a stored approval hash (i.e. quote was submitted/approved)
  let updatedStatus = null
  if (serverHash && [QuoteStatus.PENDING_APPROVAL, QuoteStatus.APPROVED, QuoteStatus.DRAFT].includes(version.status)) {
     const newHash = computeApprovalHash(draftDataJson)
     if (newHash !== serverHash) {
        // Pricing changed from the approved snapshot — revert to DRAFT
        if (version.status !== QuoteStatus.DRAFT) updatedStatus = QuoteStatus.DRAFT
     } else {
        // Pricing is identical to the approved snapshot — restore to approved status
        if (serverApprovedStatus && serverApprovedStatus !== version.status) {
           updatedStatus = serverApprovedStatus
        }
     }
  }

  if (updatedStatus) {
     await repo.updateQuoteVersion(versionId, { status: updatedStatus })
  }

  // Re-attach the server's approval metadata before saving
  if (serverHash) draftDataJson.approvalHash = serverHash
  if (serverApprovedStatus) draftDataJson.approvedStatus = serverApprovedStatus
  
  const result = await repo.updateDraft(versionId, draftDataJson)
  // Return status so frontend can update UI instantly
  return { ...result, status: updatedStatus || version.status }
}

const addPricingItems = async (versionId, items) => {
  const version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)

  const prepared = []

  for (const item of items) {
    if (![PricingItemType.TEAM_ROLE, PricingItemType.DELIVERABLE].includes(item.itemType)) {
      throwHttp(400, 'Invalid pricing item type')
    }
    const qty = Number(item.quantity || 0)
    if (!qty || qty < 1) throwHttp(400, 'Quantity must be at least 1')
    let unitPrice = item.unitPrice
    if (unitPrice === undefined || unitPrice === null) {
      unitPrice = await repo.getCatalogPrice(item.itemType, item.catalogId)
      if (unitPrice === null) throwHttp(400, 'Catalog item not found for pricing')
    }
    const total = Number(unitPrice) * qty
    prepared.push({
      quoteVersionId: Number(versionId),
      itemType: item.itemType,
      catalogId: Number(item.catalogId),
      quantity: qty,
      unitPrice: Number(unitPrice),
      totalPrice: total,
      phase: item.phase && ['PRE_WEDDING', 'ENGAGEMENT', 'WEDDING'].includes(item.phase) ? item.phase : 'WEDDING',
    })
  }

  await repo.replacePricingItems(versionId, prepared)
  return repo.getQuoteVersionById(versionId)
}

const parseTimeToMinutes = (timeStr) => {
  const s = String(timeStr || '').trim().toLowerCase()
  if (!s) return null
  const match = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/)
  if (!match) return null
  let [_, hStr, mStr, ampm] = match
  let hours = parseInt(hStr, 10)
  let minutes = parseInt(mStr || '0', 10)
  if (ampm === 'pm' && hours < 12) hours += 12
  if (ampm === 'am' && hours === 12) hours = 0
  return hours * 60 + minutes
}

const parseTimeRange = (rangeStr) => {
  if (!rangeStr) return null
  const parts = String(rangeStr).split(/[-–]/)
  if (parts.length < 2) return null
  const start = parseTimeToMinutes(parts[0])
  const end = parseTimeToMinutes(parts[1])
  if (start === null || end === null) return null
  return { start, end }
}

const calculatePricing = async (versionId) => {
  const version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)

  const draft = version.draftDataJson || {}
  const events = Array.isArray(draft.events) ? draft.events : []
  const items = Array.isArray(draft.pricingItems) ? draft.pricingItems : []

  // 0. Valid event ID set
  const validEventIds = new Set(events.map((e) => e.id).filter(Boolean))

  // 1. Fetch catalog to determine unit types and default prices
  const [teamRoles, deliverables] = await Promise.all([
    repo.getAllTeamRoles(),
    repo.getAllDeliverables(),
  ])

  const catalogMap = {}
  teamRoles.forEach((r) => {
    catalogMap[`TEAM_ROLE_${r.id}`] = { ...r, itemType: PricingItemType.TEAM_ROLE }
  })
  deliverables.forEach((d) => {
    catalogMap[`DELIVERABLE_${d.id}`] = { ...d, itemType: PricingItemType.DELIVERABLE }
  })

  // 2. Map event IDs to clean YYYY-MM-DD dates for daily grouping
  const eventIdToDate = {}
  events.forEach((e) => {
    if (e.id && e.date) {
      const d = new Date(e.date)
      if (!Number.isNaN(d.getTime())) {
        const yyyy = d.getFullYear()
        const mm = String(d.getMonth() + 1).padStart(2, '0')
        const dd = String(d.getDate()).padStart(2, '0')
        eventIdToDate[e.id] = `${yyyy}-${mm}-${dd}`
      } else {
        const parts = String(e.date).split('T')[0].split(' ')[0]
        eventIdToDate[e.id] = parts
      }
    }
  })

  // 3. Process items into Daily Maxes vs. Absolute Sums
  let calculatedPrice = 0
  const crewAllocations = {} // { [dateKey]: { [catalogKey]: Array<{ qty, price, eventId }> } }
  const delDailyMaxes = {} // { [dateKey]: { [catalogKey]: { max, price } } }

  for (const it of items) {
    // Skip orphaned items
    if (it.eventId && !validEventIds.has(it.eventId)) continue

    const catalogKey = `${it.itemType}_${it.catalogId}`
    const catalogEntry = catalogMap[catalogKey]
    
    // Team Roles are always PER_DAY as per instruction. Deliverables use catalog unitType.
    const unitType = it.itemType === PricingItemType.TEAM_ROLE ? 'PER_DAY' : (catalogEntry?.unitType || 'PER_UNIT')
    const qty = Number(it.quantity || 0)
    const price = Number(it.unitPrice ?? catalogEntry?.price ?? 0)

    const dateKey = it.eventId ? eventIdToDate[it.eventId] : null

    if (it.itemType === PricingItemType.TEAM_ROLE) {
      if (dateKey && it.eventId) {
        if (!crewAllocations[dateKey]) crewAllocations[dateKey] = {}
        if (!crewAllocations[dateKey][catalogKey]) crewAllocations[dateKey][catalogKey] = []
        crewAllocations[dateKey][catalogKey].push({ qty, price, eventId: it.eventId })
      } else {
        // Unassigned or dateless
        calculatedPrice += qty * price
      }
    } else {
      if (unitType === 'PER_DAY' && dateKey) {
        if (!delDailyMaxes[dateKey]) delDailyMaxes[dateKey] = {}
        if (!delDailyMaxes[dateKey][catalogKey]) {
          delDailyMaxes[dateKey][catalogKey] = { max: 0, price }
        }
        delDailyMaxes[dateKey][catalogKey].max = Math.max(delDailyMaxes[dateKey][catalogKey].max, qty)
      } else {
        calculatedPrice += qty * price
      }
    }
  }

  // 4. Process crew allocations using greedy track-based scheduling (mirroring frontend exactly)
  for (const dateKey in crewAllocations) {
    for (const ck in crewAllocations[dateKey]) {
      const allocations = crewAllocations[dateKey][ck]

      // Map to ranges and sort by start time
      const sorted = allocations.map((alloc) => {
        const event = events.find((e) => e.id === alloc.eventId)
        const range = parseTimeRange(event?.time)
        return {
          qty: alloc.qty,
          price: alloc.price,
          start: range ? range.start : null,
          end: range ? range.end : null,
        }
      }).sort((a, b) => {
        if (a.start === null && b.start === null) return 0
        if (a.start === null) return 1
        if (b.start === null) return -1
        return a.start - b.start
      })

      const tracks = []

      for (const alloc of sorted) {
        if (alloc.start === null || alloc.end === null) {
          tracks.push({ end: null, maxQty: alloc.qty, price: alloc.price })
          continue
        }

        const compTrack = tracks.find((t) => t.end !== null && t.end <= alloc.start)
        if (compTrack) {
          compTrack.end = alloc.end
          compTrack.maxQty = Math.max(compTrack.maxQty, alloc.qty)
          compTrack.price = Math.max(compTrack.price, alloc.price)
        } else {
          tracks.push({ end: alloc.end, maxQty: alloc.qty, price: alloc.price })
        }
      }

      for (const { maxQty, price } of tracks) {
        calculatedPrice += maxQty * price
      }
    }
  }

  // 5. Add deliverable daily maxes
  for (const dateKey in delDailyMaxes) {
    for (const ck in delDailyMaxes[dateKey]) {
      const { max, price } = delDailyMaxes[dateKey][ck]
      calculatedPrice += max * price
    }
  }

  return repo.updateQuoteVersion(versionId, { calculatedPrice })
}

const addNegotiation = async (versionId, payload) => {
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  if (!Object.values(NegotiationType).includes(payload.type)) {
    throwHttp(400, 'Invalid negotiation type')
  }
  return repo.createNegotiation(versionId, payload)
}

const listNegotiations = async (versionId, pagination) => {
  return repo.listNegotiations(versionId, pagination)
}

const submitForApproval = async (versionId, note, auth) => {
  // Sync calculated price freshly before evaluation
  await calculatePricing(versionId)
  
  let version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)

  const currentDraft = version.draftDataJson || {}
  const currentHash = computeApprovalHash(currentDraft)
  currentDraft.approvalHash = currentHash
  currentDraft.approvedStatus = QuoteStatus.PENDING_APPROVAL
  
  // Lapse any older pending approval notifications for this quote
  const leadId = version.quoteGroup?.leadId
  const quoteLink = leadId ? `/leads/${leadId}/quotes/${versionId}` : null
  await repo.lapseApprovalNotifications(quoteLink)

  await repo.updateDraft(versionId, currentDraft)
  version = await repo.updateQuoteVersion(versionId, { status: QuoteStatus.PENDING_APPROVAL })

  const { meetsAutoApprove, details } = checkTierAutoApproval(version)
  const proposerName = await repo.getNotificationUserName(auth?.sub)

  if (meetsAutoApprove) {
    const approvedDraft = { ...(version.draftDataJson || {}) }
    approvedDraft.approvedStatus = QuoteStatus.APPROVED

    const sig = await repo.getUserSignature(auth?.sub)
    if (sig) {
      approvedDraft.adminSignatureName = sig.name
      if (sig.signature_image) approvedDraft.adminSignatureImage = sig.signature_image
      if (sig.signature_image_dark) approvedDraft.adminSignatureImageDark = sig.signature_image_dark
    }

    await repo.updateDraft(versionId, approvedDraft)

    const title = version.quoteGroup?.title || 'Quote'
    const clientName = getProposalClientName(approvedDraft, version.quoteGroup)
    version = await repo.updateQuoteVersion(versionId, { status: QuoteStatus.APPROVED })
    await repo.createApproval(versionId, { note: 'Auto-approved by system (all tiers within 10% tolerance)' })
    await repo.createNotification({
      ...(await getAssignedUserTarget(leadId)),
      title: 'Quote Auto-Approved ⚡',
      message: `Proposal for ${clientName} (${title}) was automatically approved.`,
      category: 'PROPOSAL',
      type: 'SUCCESS',
      linkUrl: leadId ? `/leads/${leadId}/quotes/${versionId}` : undefined
    })
  } else {
    const flagged = details.filter(d => d.pct > 10)
    const reasonText = flagged.length > 0
      ? ' ' + flagged.map(d => `${d.tier}: ${d.pct}% off (Client: ₹${d.client.toLocaleString('en-IN')}, System: ₹${d.system.toLocaleString('en-IN')})`).join('; ')
      : ''
      const title = version.quoteGroup?.title || 'Quote'
      const clientName = getProposalClientName(version.draftDataJson, version.quoteGroup)
      await repo.createNotification({
      roleTarget: 'admin',
      title: 'Quote Approval Required 📝',
      message: `${proposerName} wants approval for ${clientName}'s proposal (${title}).${reasonText}`,
      category: 'PROPOSAL',
      type: 'WARNING',
      isActionRequired: true,
      linkUrl: leadId ? `/leads/${leadId}/quotes/${versionId}` : undefined
    })
  }

  return version
}

const approveVersion = async (versionId, payload, auth) => {
  assertAdminAuth(auth, 'Only administrators can approve quotes')
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)
  
  const currentDraft = version.draftDataJson || {}
  currentDraft.approvalHash = computeApprovalHash(currentDraft)
  currentDraft.approvedStatus = QuoteStatus.APPROVED

  // Attach manual approver signature using authenticated admin ID only
  const approverId = auth.sub
  const sig = await repo.getUserSignature(approverId)
  if (sig) {
    currentDraft.adminSignatureName = sig.name
    if (sig.signature_image) currentDraft.adminSignatureImage = sig.signature_image
    if (sig.signature_image_dark) currentDraft.adminSignatureImageDark = sig.signature_image_dark
  }

  await repo.updateDraft(versionId, currentDraft)

  const updated = await repo.updateQuoteVersion(versionId, { status: QuoteStatus.APPROVED })
  const approverName = await repo.getNotificationUserName(approverId)
  const clientName = getProposalClientName(version.draftDataJson, version.quoteGroup)
  
  await repo.createApproval(versionId, {
    approvedBy: approverId,
    note: payload.note,
    approvedAt: new Date(),
  })
  
  await repo.createNotification({
    ...(await getAssignedUserTarget(version.quoteGroup?.leadId)),
    title: 'Quote Approved ✅',
    message: `${clientName}'s quote was approved by ${approverName}.`,
    category: 'PROPOSAL',
    type: 'SUCCESS',
    linkUrl: `/leads/${version.quoteGroup?.leadId}/quotes/${versionId}`
  })

  return updated
}

const rejectVersion = async (versionId, payload, auth) => {
  assertAdminAuth(auth, 'Only administrators can reject quotes')
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  const updated = await repo.updateQuoteVersion(versionId, { status: QuoteStatus.ADMIN_REJECTED })
  
  const rejectorId = auth.sub
  const rejectorName = await repo.getNotificationUserName(rejectorId)
  const clientName = getProposalClientName(version.draftDataJson, version.quoteGroup)

  if (payload.note) {
    await repo.createNegotiation(versionId, {
      type: NegotiationType.INTERNAL_NOTE,
      message: payload.note,
      createdBy: rejectorId,
    })
  }
  
  await repo.createNotification({
    ...(await getAssignedUserTarget(version.quoteGroup?.leadId)),
    title: 'Quote Disapproved ❌',
    message: `${clientName}'s quote was disapproved by ${rejectorName}. ${payload.note ? `Reason: ${payload.note}` : ''}`,
    category: 'PROPOSAL',
    type: 'ERROR',
    isActionRequired: true,
    linkUrl: `/leads/${version.quoteGroup?.leadId}/quotes/${versionId}`
  })

  return updated
}

const sendQuote = async (versionId, expiresAt, draftDataJson) => {
  const version = await repo.getQuoteVersionById(versionId)
  assertLatestEditable(version)
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)

  if (draftDataJson && typeof draftDataJson === 'object') {
    await repo.updateQuoteVersion(versionId, { draftDataJson })
    version.draftDataJson = draftDataJson
  }

  const effective = getEffectivePrice(version)
  const minimum = toNumber(version.minimumPrice) ?? 0
  
  if (version.status === QuoteStatus.PENDING_APPROVAL) {
    throwHttp(400, 'Cannot send quote while it is pending admin approval')
  }
  
  if (effective < minimum && version.status !== QuoteStatus.APPROVED) {
    throwHttp(400, 'Approval required before sending below minimum price')
  }

  let draftData = version.draftDataJson || {}
  if (!draftData.expirySettings) draftData.expirySettings = {}
  if (!draftData.expirySettings.validUntil) {
    const dDate = new Date()
    dDate.setDate(dDate.getDate() + 14)
    draftData.expirySettings.validUntil = dDate.toISOString().split('T')[0]
    await repo.updateQuoteVersion(versionId, { draftDataJson: draftData })
    version.draftDataJson = draftData 
  }

  // Generate short 6-char token with collision check
  let token
  for (let attempt = 0; attempt < 5; attempt++) {
    token = crypto.randomBytes(4).toString('base64url').slice(0, 6)
    const existing = await repo.getProposalByToken(token)
    if (!existing) break
  }
  const safeSnapshot = await buildProposalSnapshot(version)
  
  // Set expiry to end-of-day IST (23:59:59 IST = 18:29:59 UTC)
  let finalExpiresAt = null
  if (draftData.expirySettings.validUntil) {
    const [y, m, d] = draftData.expirySettings.validUntil.split('-').map(Number)
    finalExpiresAt = new Date(Date.UTC(y, m - 1, d, 18, 29, 59))
  }

  await repo.createProposalSnapshot(versionId, {
    proposalToken: token,
    snapshotJson: safeSnapshot,
    expiresAt: finalExpiresAt,
  })

  await repo.updateQuoteVersion(versionId, { status: QuoteStatus.SENT })
  await repo.expireOtherVersions(version.quoteGroupId, versionId)

  return { proposalToken: token, status: QuoteStatus.SENT }
}

const updateQuoteExpiry = async (versionId, { validUntil, expiresAt } = {}) => {
  const version = await repo.getQuoteVersionById(versionId)
  if (!version) throwHttp(404, 'Quote version not found')
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)

  const { prisma } = require('./prisma')
  // Strict lock: only the latest quote version can have its expiry modified
  if (version.quoteGroupId) {
    const newerVersion = await prisma.quoteVersion.findFirst({
      where: {
        quoteGroupId: version.quoteGroupId,
        versionNumber: { gt: version.versionNumber }
      }
    })
    if (newerVersion || version.isLatest === false) {
      throwHttp(400, 'Only the latest quote version can have its expiry date modified.')
    }
  }

  let finalExpiresAt = null
  let dateString = validUntil || null

  if (dateString) {
    const [y, m, d] = dateString.split('-').map(Number)
    finalExpiresAt = new Date(Date.UTC(y, m - 1, d, 18, 29, 59)) // 23:59:59 IST
  } else if (expiresAt) {
    finalExpiresAt = new Date(expiresAt)
    dateString = finalExpiresAt.toISOString().slice(0, 10)
  }

  // Update proposal_snapshots
  const snapshots = await prisma.proposalSnapshot.findMany({
    where: { quoteVersionId: Number(versionId) }
  })

  for (const snap of snapshots) {
    const updatedSnapJson = { ...(snap.snapshotJson || {}) }
    updatedSnapJson.draftData = updatedSnapJson.draftData || {}
    updatedSnapJson.draftData.expirySettings = {
      ...(updatedSnapJson.draftData.expirySettings || {}),
      validUntil: dateString
    }
    await prisma.proposalSnapshot.update({
      where: { id: snap.id },
      data: {
        expiresAt: finalExpiresAt,
        snapshotJson: updatedSnapJson
      }
    })
  }

  // Update quoteVersion draftDataJson
  const draft = version.draftDataJson || {}
  draft.expirySettings = {
    ...(draft.expirySettings || {}),
    validUntil: dateString
  }

  const updatePayload = { draftDataJson: draft }

  // If quote was EXPIRED and new date is explicitly set to a future time, reactivate to SENT
  // Clearing the date (null) should NOT reactivate
  let newStatus = version.status
  if (version.status === QuoteStatus.EXPIRED) {
    if (finalExpiresAt && finalExpiresAt.getTime() > Date.now()) {
      newStatus = QuoteStatus.SENT
      updatePayload.status = newStatus
      // Expire other versions in this quote group so only this version is active
      await repo.expireOtherVersions(version.quoteGroupId, versionId)
    }
  }

  await repo.updateQuoteVersion(versionId, updatePayload)

  return {
    success: true,
    versionId: Number(versionId),
    validUntil: dateString,
    expiresAt: finalExpiresAt,
    status: newStatus
  }
}

const buildProposalSnapshot = async (version) => {
  const items = version.items || []
  const itemSnapshots = []
  for (const item of items) {
    const name = await repo.getCatalogLabel(item.itemType, item.catalogId)
    itemSnapshots.push({
      type: item.itemType,
      name: name || 'Item',
      quantity: Number(item.quantity || 0),
      unitPrice: Number(item.unitPrice || 0),
      totalPrice: Number(item.totalPrice || 0),
    })
  }

  let calculatedPrice = toNumber(version.calculatedPrice)
  const itemTotal = itemSnapshots.reduce((acc, it) => acc + (it.totalPrice || 0), 0)
  if (!calculatedPrice || calculatedPrice === 0) calculatedPrice = itemTotal

  const override = toNumber(version.salesOverridePrice)
  const resolvedPricing = resolveQuotePricing({
    draftData: version.draftDataJson || {},
    salesOverridePrice: override,
    targetPrice: toNumber(version.targetPrice),
    fallbackTitle: version.quoteGroup?.title || 'Proposal',
  })
  const effectivePrice = resolvedPricing.final_price > 0
    ? resolvedPricing.final_price
    : ((override !== null && !Number.isNaN(override)) ? override : 0)

  return {
    quoteTitle: version.quoteGroup?.title || 'Proposal',
    versionNumber: version.versionNumber,
    status: version.status,
    calculatedPrice: calculatedPrice,
    salesOverridePrice: override,
    effectivePrice: effectivePrice,
    targetPrice: toNumber(version.targetPrice),
    softDiscountPrice: toNumber(version.softDiscountPrice),
    minimumPrice: toNumber(version.minimumPrice),
    items: itemSnapshots,
    draftData: version.draftDataJson || null,
    createdAt: version.createdAt,
  }
}

const ensureProposalAccessible = async (snapshot) => {
  if (!snapshot) throwHttp(404, 'Proposal not found')

  // Rule: If the lead is marked as 'Lost' or 'Rejected', all its quotes are instantly expired/inaccessible
  const leadStatus = snapshot.quoteVersion?.quoteGroupId ? await repo.getLeadStatusByQuoteGroupId(snapshot.quoteVersion.quoteGroupId) : null
  if (leadStatus === 'Lost' || leadStatus === 'Rejected') {
    const err = new Error('This proposal link has expired.')
    err.statusCode = 410
    err.code = 'PROPOSAL_EXPIRED'
    throw err
  }

  // Rule: Once any quote group on this lead is ACCEPTED, all other quote groups become invalid
  const snapshotLeadId = snapshot.quoteVersion?.quoteGroup?.leadId
  const snapshotGroupId = snapshot.quoteVersion?.quoteGroupId
  if (snapshotLeadId && snapshotGroupId) {
    const acceptedGroupId = await getAcceptedQuoteGroupIdForLead(snapshotLeadId)
    if (acceptedGroupId && Number(acceptedGroupId) !== Number(snapshotGroupId)) {
      const err = new Error('This proposal is no longer valid because another quote has been accepted.')
      err.statusCode = 410
      err.code = 'PROPOSAL_EXPIRED'
      throw err
    }
  }

  // Determine effective expiry: live quoteVersion setting and DB expiresAt take priority over frozen snapshotJson
  let effectiveExpiry = null
  const liveValidUntil = snapshot.quoteVersion?.draftDataJson?.expirySettings?.validUntil
  const snapValidUntil = snapshot.snapshotJson?.draftData?.expirySettings?.validUntil

  if (liveValidUntil) {
    const [y, m, d] = liveValidUntil.split('-').map(Number)
    effectiveExpiry = new Date(Date.UTC(y, m - 1, d, 18, 29, 59)) // 23:59:59 IST
  } else if (snapshot.expiresAt) {
    effectiveExpiry = new Date(snapshot.expiresAt)
  } else if (snapValidUntil) {
    const [y, m, d] = snapValidUntil.split('-').map(Number)
    effectiveExpiry = new Date(Date.UTC(y, m - 1, d, 18, 29, 59))
  }

  // If DB expiresAt was explicitly extended into the future, always honor it
  if (snapshot.expiresAt && new Date(snapshot.expiresAt).getTime() > Date.now()) {
    effectiveExpiry = new Date(snapshot.expiresAt)
  }

  // Sync the DB column and snapshotJson if effectiveExpiry is set
  if (effectiveExpiry) {
    const dateString = effectiveExpiry.toISOString().slice(0, 10)
    const currentSnapValidUntil = snapshot.snapshotJson?.draftData?.expirySettings?.validUntil
    if (
      !snapshot.expiresAt ||
      new Date(snapshot.expiresAt).getTime() !== effectiveExpiry.getTime() ||
      currentSnapValidUntil !== dateString
    ) {
      const { prisma } = require('./prisma')
      const updatedSnapJson = { ...(snapshot.snapshotJson || {}) }
      updatedSnapJson.draftData = updatedSnapJson.draftData || {}
      updatedSnapJson.draftData.expirySettings = {
        ...(updatedSnapJson.draftData.expirySettings || {}),
        validUntil: dateString
      }
      await prisma.proposalSnapshot.update({
        where: { id: snapshot.id },
        data: {
          expiresAt: effectiveExpiry,
          snapshotJson: updatedSnapJson
        }
      }).catch(() => {})
    }
  }

  if (effectiveExpiry && effectiveExpiry.getTime() < Date.now()) {
    // Don't expire quotes that are already signed (ADVANCE_AWAITING) or accepted
    if (snapshot.quoteVersion?.id && snapshot.quoteVersion?.status === QuoteStatus.SENT) {
      await repo.updateQuoteVersion(snapshot.quoteVersion.id, { status: 'EXPIRED' })
      snapshot.quoteVersion.status = QuoteStatus.EXPIRED
      
      // Notify Sales
      await repo.createNotification({
        ...(await getAssignedUserTarget(snapshot.quoteVersion?.quoteGroup?.leadId)),
        title: 'Proposal Expired',
        message: `Proposal expired for: ${snapshot.quoteVersion?.quoteGroup?.title || snapshot.snapshotJson?.quoteTitle}`,
        category: 'PROPOSAL',
        type: 'WARNING',
        linkUrl: `/proposalanalytics/${snapshot.id}`
      })
    }
    // Only block access if it was actually expired (not signed/accepted/superseded)
    if (
      snapshot.quoteVersion?.status !== 'ADVANCE_AWAITING' &&
      snapshot.quoteVersion?.status !== QuoteStatus.ACCEPTED &&
      snapshot.quoteVersion?.status !== 'SUPERSEDED'
    ) {
      const err = new Error('This proposal link has expired.')
      err.statusCode = 410
      err.code = 'PROPOSAL_EXPIRED'
      throw err
    }
  }

  if (
    snapshot.quoteVersion?.status !== QuoteStatus.SENT &&
    snapshot.quoteVersion?.status !== QuoteStatus.ACCEPTED &&
    snapshot.quoteVersion?.status !== QuoteStatus.APPROVED &&
    snapshot.quoteVersion?.status !== 'ADVANCE_AWAITING' &&
    snapshot.quoteVersion?.status !== 'SUPERSEDED'
  ) {
    const err = new Error('This proposal link has expired.')
    err.statusCode = 410
    err.code = 'PROPOSAL_EXPIRED'
    throw err
  }
}

const getProposalSnapshot = async (token) => {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)
  const data = snapshot.snapshotJson || {}
  
  // Real-time prune deleted testimonials from snapshot
  const activeIds = new Set(await repo.getActiveTestimonialIds())
  if (data.draftData && Array.isArray(data.draftData.testimonials)) {
    data.draftData.testimonials = data.draftData.testimonials.filter(t => t && activeIds.has(Number(t.id)))
  }
  
  // Retroactively fix missing totals in existing snapshots
  if (!data.effectivePrice || data.effectivePrice === 0) {
    const items = data.items || []
    const itemTotal = items.reduce((acc, it) => acc + (it.totalPrice || 0), 0)
    if (itemTotal > 0) {
      data.calculatedPrice = data.calculatedPrice || itemTotal
      data.effectivePrice = data.salesOverridePrice || data.calculatedPrice
    }
  }

  if (snapshot.expiresAt) {
    data.expiresAt = snapshot.expiresAt
  }

  if (snapshot.quoteVersion) {
    data.status = snapshot.quoteVersion.status
    const liveDraft = snapshot.quoteVersion.draftDataJson || {}
    if (!data.draftData) data.draftData = {}
    if (liveDraft.signatureName) data.draftData.signatureName = liveDraft.signatureName
    if (liveDraft.signatureImage) data.draftData.signatureImage = liveDraft.signatureImage
    if (liveDraft.signatureImageDark) data.draftData.signatureImageDark = liveDraft.signatureImageDark
    if (liveDraft.selectedTierId) data.draftData.selectedTierId = liveDraft.selectedTierId
    if (liveDraft.agreementTerms) data.draftData.agreementTerms = liveDraft.agreementTerms
    if (liveDraft.agreementTermsVersion) data.draftData.agreementTermsVersion = liveDraft.agreementTermsVersion
    if (liveDraft.agreementSignedAt) data.draftData.agreementSignedAt = liveDraft.agreementSignedAt

    // Surface persisted paymentUrl for ADVANCE_AWAITING status
    if (liveDraft.paymentUrl) data.paymentUrl = liveDraft.paymentUrl

    // Sync live pricing tiers, pricing mode, and payment schedule from quote version draft if available
    if (Array.isArray(liveDraft.tiers) && liveDraft.tiers.length > 0) {
      data.draftData.tiers = liveDraft.tiers
    }
    if (liveDraft.pricingMode) {
      data.draftData.pricingMode = liveDraft.pricingMode
    }
    if (Array.isArray(liveDraft.paymentSchedule) && liveDraft.paymentSchedule.length > 0) {
      data.draftData.paymentSchedule = liveDraft.paymentSchedule
    }

    const { prisma } = require('./prisma')

    // Auto-heal snapshotJson in DB if out of sync with version draft
    if (
      JSON.stringify(snapshot.snapshotJson?.draftData?.tiers) !== JSON.stringify(data.draftData.tiers) ||
      snapshot.snapshotJson?.draftData?.selectedTierId !== data.draftData.selectedTierId ||
      JSON.stringify(snapshot.snapshotJson?.draftData?.paymentSchedule) !== JSON.stringify(data.draftData.paymentSchedule)
    ) {
      const updatedSnapJson = { ...(snapshot.snapshotJson || {}), draftData: data.draftData }
      await prisma.proposalSnapshot.update({
        where: { id: snapshot.id },
        data: { snapshotJson: updatedSnapJson }
      }).catch(() => {})
    }
    
    // If superseded, find the latest active token to redirect
    if (data.status === 'SUPERSEDED') {
      const latest = await prisma.quoteVersion.findFirst({
        where: { 
          quoteGroupId: snapshot.quoteVersion.quoteGroupId,
          status: { in: ['SENT', 'ACCEPTED', 'APPROVED', 'ADVANCE_AWAITING'] }
        },
        orderBy: { versionNumber: 'desc' },
        include: { proposalSnapshots: { orderBy: { createdAt: 'desc' }, take: 1 } }
      })
      if (latest && latest.proposalSnapshots && latest.proposalSnapshots.length > 0) {
        data.redirectToken = latest.proposalSnapshots[0].proposalToken
      }
    }

    // Check if this is a revision of an already accepted/signed proposal
    if (data.status === 'SENT') {
      const priorAccepted = await prisma.quoteVersion.findFirst({
        where: {
          quoteGroupId: snapshot.quoteVersion.quoteGroupId,
          status: { in: ['ACCEPTED', 'SUPERSEDED', 'ADVANCE_AWAITING'] },
          versionNumber: { lt: snapshot.quoteVersion.versionNumber }
        }
      })
      if (priorAccepted) {
        data.isRevisionOfAccepted = true
      }
    }
  }

  const settingsService = require('../settings/settings.service')
  data.bankDetails = await settingsService.getSetting('bank_details')

  return data
}

const trackProposalView = async (token, meta) => {
  // Primary check: if viewer has a valid CRM login cookie, they're staff — skip logging
  if (meta?.req) {
    try {
      const authToken = (meta.req.cookies && meta.req.cookies['mv_auth']) || null
      if (authToken) {
        // Use fastify's built-in JWT verify (req.jwtVerify is available on fastify requests)
        const decoded = await meta.req.server.jwt.verify(authToken)
        if (decoded && decoded.sub) {
          // Also save their current IP so future IP-only checks work too
          if (meta.ip) {
            const { pool } = require('../../db')
            pool.query('INSERT INTO known_internal_ips (ip) VALUES ($1) ON CONFLICT (ip) DO UPDATE SET last_seen_at = NOW()', [meta.ip]).catch(() => {})
          }
          return { success: true }
        }
      }
    } catch (e) { /* cookie invalid or expired — treat as external client */ }
  }
  // Secondary check: IP-based filtering
  if (meta?.ip && await repo.isInternalIp(meta.ip)) return
  const snapshot = await repo.getProposalByToken(token)
  let isExpired = false
  try {
    await ensureProposalAccessible(snapshot)
  } catch (err) {
    if (err.statusCode === 410) {
      isExpired = true
    } else {
      throw err
    }
  }

  await repo.incrementProposalView(token)
  const view = await repo.createProposalView(snapshot.id, meta)
  const viewId = view?.id ?? null
  
  const isFirstTime = (snapshot.viewCount || 0) === 0
  
  const json = snapshot.snapshotJson || {}
  const draft = json.draftData || {}
  const hero = draft.hero || {}
  const bride = (hero.brideName || hero.bride_name || draft.brideName || draft.bride_name || '').trim()
  const groom = (hero.groomName || hero.groom_name || draft.groomName || draft.groom_name || '').trim()
  const lead = (hero.leadName || hero.lead_name || draft.leadName || draft.lead_name || '').trim()
  const cNames = (hero.coupleNames || hero.couple_names || draft.coupleNames || draft.couple_names || '').trim()
  let clientName = cNames || (bride && groom ? `${bride} & ${groom}` : lead)
  if (!clientName) clientName = 'A client'
  const proposalTitle = snapshot.quoteVersion?.quoteGroup?.title || json.quoteTitle || 'Proposal'

  const viewTypeTitle = isExpired ? 'Expired Proposal Opened 🚨' : isFirstTime ? 'Proposal Viewed (First Time) 👀' : 'Proposal Viewed Again'
  const notifType = isExpired ? 'WARNING' : isFirstTime ? 'SUCCESS' : 'INFO'
  const notifMessage = isExpired 
    ? `${clientName} tried to view: ${proposalTitle} (It is expired)`
    : `${clientName} is currently viewing: ${proposalTitle}`
  
  // Notify Sales
  await repo.createNotification({
    ...(await getAssignedUserTarget(snapshot.quoteVersion?.quoteGroup?.leadId)),
    title: viewTypeTitle,
    message: notifMessage,
    category: 'PROPOSAL',
    type: notifType,
    linkUrl: `/proposalanalytics/${snapshot.id}`
  })
  
  if (isExpired) {
    const err = new Error('This proposal link has expired.')
    err.statusCode = 410
    err.code = 'PROPOSAL_EXPIRED'
    throw err
  }

  return { success: true, viewId }
}

const Razorpay = require('razorpay')
const zlib = require('zlib')

const SIGNATURE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i

const paethPredictor = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

const pngHasVisibleInk = (dataUrl) => {
  const match = String(dataUrl || '').trim().match(SIGNATURE_DATA_URL_RE)
  if (!match || match[1].toLowerCase() !== 'png') return true
  const buf = Buffer.from(match[2], 'base64')
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return false

  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idats = []

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > buf.length) break
    if (type === 'IHDR' && len >= 10) {
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf[dataStart + 8]
      colorType = buf[dataStart + 9]
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    pos = dataEnd + 4
  }

  if (!idats.length) return false
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
  if (width <= 0 || height <= 0 || bitDepth !== 8) {
    let nonZero = 0
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== 0 && ++nonZero >= 500) return true
    }
    return false
  }

  const bpp = channels
  const rowBytes = width * bpp
  const stride = 1 + rowBytes
  if (raw.length < stride * height) return false

  let prevRow = Buffer.alloc(rowBytes)
  let currRow = Buffer.alloc(rowBytes)
  let inkPixels = 0
  let minX = width
  let maxX = -1
  let minY = height
  let maxY = -1

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride
    const filter = raw[rowStart]
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[rowStart + 1 + i]
      const a = i >= bpp ? currRow[i - bpp] : 0
      const b = prevRow[i]
      const c = i >= bpp ? prevRow[i - bpp] : 0
      if (filter === 0) currRow[i] = x
      else if (filter === 1) currRow[i] = (x + a) & 0xff
      else if (filter === 2) currRow[i] = (x + b) & 0xff
      else if (filter === 3) currRow[i] = (x + ((a + b) >> 1)) & 0xff
      else currRow[i] = (x + paethPredictor(a, b, c)) & 0xff
    }

    for (let x = 0; x < width; x++) {
      const px = x * bpp
      const hasInk = (colorType === 6 || colorType === 4)
        ? currRow[px + bpp - 1] > 10
        : (currRow[px] > 10 || (bpp > 1 && (currRow[px + 1] > 10 || currRow[px + 2] > 10)))
      if (hasInk) {
        inkPixels++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }

    const tmp = prevRow
    prevRow = currRow
    currRow = tmp
  }

  const bboxWidth = maxX >= minX ? maxX - minX + 1 : 0
  const bboxHeight = maxY >= minY ? maxY - minY + 1 : 0
  return inkPixels >= 600 && bboxWidth >= 80 && (bboxWidth + bboxHeight) >= 130
}

const validateClientSignature = ({ signatureName, signatureImage, signatureImageDark }) => {
  if (!signatureName || String(signatureName).trim().length < 2) {
    throwHttp(400, 'Please enter your full name to sign.')
  }
  const hasLight = typeof signatureImage === 'string' && SIGNATURE_DATA_URL_RE.test(signatureImage.trim())
  const hasDark = typeof signatureImageDark === 'string' && SIGNATURE_DATA_URL_RE.test(signatureImageDark.trim())
  if (!hasLight && !hasDark) {
    throwHttp(400, 'Please draw your signature before submitting.')
  }
  if (hasLight) {
    let hasInk = false
    try {
      hasInk = pngHasVisibleInk(signatureImage)
    } catch {
      throwHttp(400, 'Invalid signature image. Please draw your signature again.')
    }
    if (!hasInk) {
      throwHttp(400, 'Please draw your signature before submitting.')
    }
  }
}

const acceptProposal = async (token, { tierId, signatureName, signatureImage, signatureImageDark } = {}) => {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)

  const version = await repo.getQuoteVersionById(snapshot.quoteVersionId)
  if (!version) throwHttp(404, 'Quote version not found')
  if (version.status === 'SUPERSEDED') {
    throwHttp(400, 'This proposal has been superseded by a newer version.')
  }

  const draft = version.draftDataJson || {}
  const alreadyHasValidSig =
    ['ACCEPTED', 'ADVANCE_AWAITING'].includes(version.status) &&
    (draft.signatureImage
      ? (() => { try { return pngHasVisibleInk(draft.signatureImage) } catch { return false } })()
      : Boolean(draft.signatureImageDark))
  if (alreadyHasValidSig) {
    throwHttp(400, 'This agreement has already been signed.')
  }

  validateClientSignature({ signatureName, signatureImage, signatureImageDark })

  // 1. Save signature data + snapshot agreement terms (legal lock)
  draft.signatureName = String(signatureName).trim()
  if (signatureImage) draft.signatureImage = signatureImage
  if (signatureImageDark) draft.signatureImageDark = signatureImageDark
  
  // Stamp the T&C that were in effect at signing time — immutable for this agreement
  const { AGREEMENT_TERMS, AGREEMENT_TERMS_VERSION } = require('./agreement-terms')
  draft.agreementTerms = AGREEMENT_TERMS
  draft.agreementTermsVersion = AGREEMENT_TERMS_VERSION
  draft.agreementSignedAt = new Date().toISOString()

  // 2. Check if this booking has already been paid/converted (never treat unpaid SUPERSEDED as paid)
  const { prisma } = require('./prisma')
  const leadId = snapshot.quoteVersion?.quoteGroup?.leadId
  const quoteGroupId = snapshot.quoteVersion?.quoteGroupId

  const priorAcceptedVersion = await prisma.quoteVersion.findFirst({
     where: {
       quoteGroupId,
       status: 'ACCEPTED',
       versionNumber: { lt: snapshot.quoteVersion.versionNumber }
     }
  })

  const existingProject = (leadId || quoteGroupId)
    ? await pool.query(
        'SELECT id FROM projects WHERE lead_id = $1 OR quote_group_id = $2 LIMIT 1',
        [leadId ? Number(leadId) : -1, quoteGroupId ? Number(quoteGroupId) : -1]
      )
    : { rows: [] }

  const priorAccepted = Boolean(priorAcceptedVersion || existingProject.rows.length > 0)

  // Check if any prior version was signed (awaiting advance or previously superseded) — still counts as a revision
  const priorSigned = !priorAccepted ? await prisma.quoteVersion.findFirst({
     where: {
       quoteGroupId,
       status: { in: ['ADVANCE_AWAITING', 'SUPERSEDED'] },
       versionNumber: { lt: snapshot.quoteVersion.versionNumber }
     }
  }) : null

  const isRevision = !!(priorAccepted || priorSigned)

  // 3. (Payment link is now generated on-demand when the client clicks "Continue to Pay Advance")
  const paymentUrl = null

  // 5. Set status: Keep ACCEPTED only if already ACCEPTED or booking is actually paid/converted; otherwise ADVANCE_AWAITING
  const newStatus = (version.status === QuoteStatus.ACCEPTED || priorAccepted) ? QuoteStatus.ACCEPTED : QuoteStatus.ADVANCE_AWAITING
  const updatePayload = { status: newStatus }

  const effectiveTierId = tierId || draft.selectedTierId || draft.tiers?.[0]?.id
  if (tierId) {
     draft.selectedTierId = tierId
  }
  if (effectiveTierId) {
     const tier = draft.tiers?.find(t => t.id === effectiveTierId)
     if (tier) {
        updatePayload.salesOverridePrice = tier.discountedPrice ?? tier.overridePrice ?? tier.price
        updatePayload.overrideReason = `Client selected ${tier.name} tier`
     }
  }

  updatePayload.draftDataJson = draft
  await repo.updateQuoteVersion(snapshot.quoteVersionId, updatePayload)

  // 6. Handle revision superseding — mark all prior signed/paid versions as SUPERSEDED
  if (isRevision) {
     await prisma.quoteVersion.updateMany({
       where: { 
         quoteGroupId,
         id: { not: snapshot.quoteVersionId },
         status: { in: ['ACCEPTED', 'ADVANCE_AWAITING'] }
       },
       data: { status: 'SUPERSEDED' }
     })
  }

  // 7. Update lead status & sync pricing from the accepted/signed quote
  if (leadId) {
    if (newStatus === QuoteStatus.ACCEPTED) {
      // Revision of paid version — already paid, mark as Converted (preserve initial conversion/signed date)
      await pool.query(`UPDATE leads SET status = 'Converted', converted_at = COALESCE(converted_at, awaiting_advance_since, NOW()) WHERE id = $1`, [leadId])
    } else {
      // New agreement or revision of unpaid — awaiting advance (preserve first signed timestamp)
      await pool.query(`UPDATE leads SET status = 'Awaiting Advance', awaiting_advance_since = COALESCE(awaiting_advance_since, NOW()), converted_at = COALESCE(converted_at, NOW()) WHERE id = $1`, [leadId])
    }

    // Sync Lead Pricing to the accepted tier (or version-level display price; never calculatedPrice)
    const pricing = resolveQuotePricing({
      draftData: draft,
      salesOverridePrice: updatePayload.salesOverridePrice ?? version.salesOverridePrice,
      targetPrice: version.targetPrice,
    })
    const syncAmount = pricing.display_price > 0 ? pricing.display_price : null
    const syncDiscount = pricing.discount_amount > 0 ? pricing.final_price : null
    if (syncAmount != null) {
      await repo.syncLeadPricing(leadId, syncAmount, syncDiscount).catch(() => {})
    }

    // Expire all other quote groups for this lead
    if (quoteGroupId) {
      await repo.expireOtherQuoteGroups(leadId, quoteGroupId, {
        expireAdvanceAwaiting: newStatus === QuoteStatus.ACCEPTED,
      }).catch(() => {})
    }

    // Update project reference if already converted
    await pool.query(
      `UPDATE projects 
       SET quote_group_id = $1, quote_version_id = $2, proposal_snapshot_id = $3 
       WHERE lead_id = $4`,
      [quoteGroupId, snapshot.quoteVersionId, snapshot.id, leadId]
    ).catch(() => {})

    // If revision of an already-converted project or if quote version reaches ACCEPTED, smart sync active project
    if (newStatus === QuoteStatus.ACCEPTED) {
      const { syncProjectFromQuote } = require('../../utils/syncProjectFromQuote')
      await syncProjectFromQuote(snapshot.quoteVersionId).catch((err) => {
        console.error('[acceptProposal] Smart sync failed for revised quote:', err)
      })
    }
  }

  // 8. Notify sales team
  const selectedTier = tierId && draft.tiers ? draft.tiers.find(t => t.id === tierId) : (draft.tiers?.[0] || null)
  const tierLabel = selectedTier ? ` (${selectedTier.name})` : ''
  await repo.createNotification({
    ...(await getAssignedUserTarget(snapshot.quoteVersion?.quoteGroup?.leadId)),
    title: isRevision ? 'Revised Agreement Signed ✍️' : 'Agreement Signed ✍️',
    message: `Client signed the agreement for: ${snapshot.quoteVersion?.quoteGroup?.title || snapshot.snapshotJson?.quoteTitle}${tierLabel}. ${priorAccepted ? '' : 'Awaiting advance payment.'}`,
    category: 'PROPOSAL',
    type: 'SUCCESS',
    isActionRequired: true,
    linkUrl: `/proposalanalytics/${snapshot.id}`
  })

  return { success: true, event: priorAccepted ? 'QUOTE_ACCEPTED' : 'ADVANCE_AWAITING', paymentUrl }
}

async function finalizePaidQuoteConversion({ snapshot, version, tierId, source, overrideReasonPrefix, activityMetadata }) {
  const leadId = snapshot.quoteVersion?.quoteGroup?.leadId || version.quoteGroup?.leadId
  const quoteGroupId = snapshot.quoteVersion?.quoteGroupId || version.quoteGroupId
  const draft = { ...(version.draftDataJson || {}) }
  delete draft.paymentUrl
  delete draft.paymentLinkAmountPaise
  delete draft.paymentLinkTierId

  let salesOverridePrice = toNumber(version.salesOverridePrice)
  let overrideReason = version.overrideReason ?? null
  if (tierId) {
    draft.selectedTierId = tierId
    const tier = draft.tiers?.find((t) => t.id === tierId)
    if (tier) {
      salesOverridePrice = toNumber(tier.discountedPrice ?? tier.overridePrice ?? tier.price)
      overrideReason = `${overrideReasonPrefix} ${tier.name} tier`
    }
  }

  let projectId = null
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    await client.query(
      `UPDATE quote_versions
       SET status = 'ACCEPTED',
           sales_override_price = $1,
           override_reason = $2,
           draft_data_json = $3
       WHERE id = $4`,
      [salesOverridePrice, overrideReason, JSON.stringify(draft), Number(snapshot.quoteVersionId)]
    )

    if (quoteGroupId) {
      await client.query(
        `UPDATE quote_versions
         SET status = 'SUPERSEDED'
         WHERE quote_group_id = $1
           AND id <> $2
           AND status IN ('ACCEPTED', 'ADVANCE_AWAITING', 'SENT')`,
        [Number(quoteGroupId), Number(snapshot.quoteVersionId)]
      )
    }

    if (leadId) {
      await client.query(
        `UPDATE leads
         SET status = 'Converted',
             previous_status = CASE WHEN status <> 'Converted' THEN status ELSE previous_status END,
             heat = 'Hot',
             next_followup_date = NULL,
             converted_at = COALESCE(
               converted_at,
               (
                 SELECT MIN((qv.draft_data_json->>'agreementSignedAt')::timestamp)
                 FROM quote_versions qv
                 JOIN quote_groups qg ON qg.id = qv.quote_group_id
                 WHERE qg.lead_id = $1 AND qv.draft_data_json->>'agreementSignedAt' IS NOT NULL
               ),
               NOW()
             ),
             updated_at = NOW()
         WHERE id = $1`,
        [leadId]
      )

      const pricing = resolveQuotePricing({
        draftData: draft,
        salesOverridePrice,
        targetPrice: version.targetPrice,
      })
      const amountQuoted = pricing.display_price > 0 ? pricing.display_price : null
      const discountedAmount = pricing.discount_amount > 0 ? pricing.final_price : null
      if (amountQuoted != null) {
        await client.query('UPDATE leads SET amount_quoted = $1, discounted_amount = $2 WHERE id = $3', [amountQuoted, discountedAmount, leadId])
      }

      const { createProjectFromLead } = require('../../utils/createProjectFromLead')
      const projectResult = await createProjectFromLead(leadId, client)
      projectId = projectResult.projectId
      const invoiceResult = projectResult.invoiceResult

      if (!invoiceResult) {
        const { syncProjectFromQuote } = require('../../utils/syncProjectFromQuote')
        await syncProjectFromQuote(snapshot.quoteVersionId, { client })
      } else if (invoiceResult.invoiceId && invoiceResult.advanceAmount > 0) {
        const { recordAdvancePayment } = require('../../utils/recordAdvancePayment')
        await recordAdvancePayment(client, {
          invoiceId: invoiceResult.invoiceId,
          advanceAmount: invoiceResult.advanceAmount,
          leadId,
          projectId,
          title: version.quoteGroup?.title || `Lead ${leadId}`,
          source,
        })
      }

      if (quoteGroupId) {
        await client.query(
          `UPDATE projects
           SET quote_group_id = $1, quote_version_id = $2, proposal_snapshot_id = $3
           WHERE lead_id = $4`,
          [quoteGroupId, snapshot.quoteVersionId, snapshot.id, leadId]
        )
      }

      await client.query(
        `INSERT INTO lead_activities (lead_id, activity_type, metadata, created_at)
         VALUES ($1, 'status_change', $2, NOW())`,
        [leadId, JSON.stringify(activityMetadata)]
      )
    }

    await client.query('COMMIT')
  } catch (txErr) {
    await client.query('ROLLBACK')
    console.error(`[${source}] Payment finalization transaction failed:`, txErr)
    throw txErr
  } finally {
    client.release()
  }

  if (leadId && quoteGroupId) {
    await repo.expireOtherQuoteGroups(leadId, quoteGroupId).catch(() => {})
  }

  await repo.createNotification({
    ...(await getAssignedUserTarget(leadId)),
    title: 'Advance Paid — Booking Confirmed 🎉',
    message: `Client paid advance for: ${snapshot.quoteVersion?.quoteGroup?.title || version.quoteGroup?.title || snapshot.snapshotJson?.quoteTitle}. Quote is accepted and project created!`,
    category: 'PROPOSAL',
    type: 'SUCCESS',
    isActionRequired: source !== 'razorpay',
    linkUrl: `/proposalanalytics/${snapshot.id}`
  })

  return projectId
}

const confirmPayment = async (token, payload = {}, { auth } = {}) => {
  const { tierId } = payload || {}
  const roles = Array.isArray(auth?.roles) ? auth.roles : auth?.role ? [auth.role] : []
  const isAdmin = Boolean(auth && roles.includes('admin'))

  if (!isAdmin) {
    const {
      razorpay_payment_id,
      razorpay_payment_link_id,
      razorpay_payment_link_reference_id = '',
      razorpay_payment_link_status,
      razorpay_signature,
    } = payload || {}

    if (
      !razorpay_payment_id ||
      !razorpay_payment_link_id ||
      !razorpay_signature ||
      razorpay_payment_link_status !== 'paid'
    ) {
      throwHttp(401, 'Authentication or verified Razorpay payment is required')
    }

    const secret = process.env.RAZORPAY_KEY_SECRET
    const keyId = process.env.RAZORPAY_KEY_ID
    if (!secret || !keyId) {
      throwHttp(500, 'Payment verification is not configured')
    }

    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(`${razorpay_payment_link_id}|${razorpay_payment_link_reference_id}|${razorpay_payment_link_status}|${razorpay_payment_id}`)
      .digest('hex')

    const sigBuf = Buffer.from(String(razorpay_signature), 'utf8')
    const expBuf = Buffer.from(expectedSig, 'utf8')
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throwHttp(401, 'Invalid Razorpay payment signature')
    }

    const rzp = new Razorpay({ key_id: keyId, key_secret: secret })
    const paymentLink = await rzp.paymentLink.fetch(razorpay_payment_link_id)
    if (!paymentLink || paymentLink.status !== 'paid' || paymentLink.notes?.token !== token) {
      throwHttp(401, 'Razorpay payment could not be verified for this proposal')
    }
  }

  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)
  
  const version = await repo.getQuoteVersionById(snapshot.quoteVersionId)
  if (!version) throwHttp(404, 'Quote version not found')
  if (version.status === 'SUPERSEDED') {
    throwHttp(400, 'This proposal has been superseded by a newer version.')
  }
  if (version.status === QuoteStatus.ACCEPTED) {
    return { success: true, alreadyAccepted: true }
  }

  const projectId = await finalizePaidQuoteConversion({
    snapshot,
    version,
    tierId,
    source: isAdmin ? 'manual' : 'razorpay',
    overrideReasonPrefix: 'Client selected',
    activityMetadata: { to: 'Converted', notes: 'Lead converted via Mark as Paid. Project auto-created.' },
  })
  
  return { success: true, event: 'QUOTE_ACCEPTED_AFTER_PAYMENT', projectId }
}

const requestAddons = async (token, { addonIds } = {}) => {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)
  
  if (!addonIds || !Array.isArray(addonIds) || addonIds.length === 0) {
    throwHttp(400, 'No addons selected')
  }

  const addonDetails = await repo.getAddonsByIds(addonIds)
  const summary = addonDetails.map(a => `${a.name} (₹${a.price})`).join(', ')
  const leadId = snapshot.quoteVersion.quoteGroup.leadId

  await repo.createLeadActivity(leadId, 'PROPOSAL_ADDON_REQUESTED', {
    token,
    addonIds,
    summary,
    note: `Client requested add-ons: ${summary}`
  })

  await repo.createLeadNote(leadId, `[PROPOSAL] Client requested add-ons: ${summary}`)

  await repo.createNotification({
    ...(await getAssignedUserTarget(leadId)),
    title: 'Client Requested Add-ons 🛒',
    message: `Client requested add-ons: ${summary}`,
    category: 'PROPOSAL',
    type: 'WARNING',
    isActionRequired: true,
    linkUrl: `/proposalanalytics/${snapshot.id}`
  })

  return { success: true }
}

const provideFeedback = async (token, { action, reason, screenshotUrl } = {}) => {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)
  const leadId = snapshot.quoteVersion.quoteGroup.leadId

  let notifTitle = 'Proposal Feedback'
  let notifMessage = ''
  let notifType = 'INFO'
  let notifActionRequired = false

  if (action === 'decline') {
    const currentStatus = snapshot.quoteVersion?.status
    if ([QuoteStatus.ACCEPTED, 'ADVANCE_AWAITING', 'SUPERSEDED'].includes(currentStatus)) {
      throwHttp(400, 'Signed, paid, or superseded proposals cannot be declined by the client.')
    }
    await repo.updateQuoteVersion(snapshot.quoteVersionId, { status: 'REJECTED' })
    await repo.createLeadActivity(leadId, 'PROPOSAL_DECLINED', { token, reason, note: `Client declined proposal. Reason: ${reason}` })
    await repo.createLeadNote(leadId, `[PROPOSAL] Client declined proposal. Reason: ${reason}`)
    notifTitle = 'Client Clicked "Not a Fit" ❌'
    notifMessage = `Client declined proposal. Reason: ${reason}`
    notifType = 'ERROR'
    notifActionRequired = true
  } else if (action === 'adjust') {
    await repo.createLeadActivity(leadId, 'PROPOSAL_ADJUSTMENT_REQUESTED', { token, reason, note: `Client requested adjustment. Focus: ${reason}` })
    await repo.createLeadNote(leadId, `[PROPOSAL] Client requested plan adjustment. Focus: ${reason}`)
    notifTitle = 'Client Clicked "Adjust This Plan" 🛠️'
    notifMessage = `Client requested adjustment. Priority: ${reason}`
    notifType = 'WARNING'
    notifActionRequired = true
  } else if (action === 'callback') {
    await repo.createLeadActivity(leadId, 'PROPOSAL_CALLBACK_REQUESTED', { token, note: `Client requested a bespoke callback.` })
    await repo.createLeadNote(leadId, `[PROPOSAL] Client requested a bespoke callback.`)
    notifTitle = 'Callback / Reserve Date Requested 📞'
    notifMessage = `Client requested a callback / reserved their date.`
    notifType = 'WARNING'
    notifActionRequired = true
  } else if (action === 'bank_transfer') {
    const meta = { token, note: `Client notified bank transfer: ${reason || ''}` }
    if (screenshotUrl) {
      meta.screenshotUrl = screenshotUrl
      // Execute the Gemini-based legitimacy scanner
      try {
        const aiResult = await analyzeScreenshot(screenshotUrl)
        if (aiResult) {
          meta.aiAnalysis = aiResult
        }
      } catch (aiErr) {
        console.warn('AI analysis failed to run:', aiErr?.message)
      }
    }
    await repo.createLeadActivity(leadId, 'PROPOSAL_BANK_TRANSFER_NOTIFIED', meta)
    
    const noteText = `[PROPOSAL] Client notified bank transfer: ${reason || ''}${screenshotUrl ? `\nPayment Receipt: ${screenshotUrl}` : ''}`
    await repo.createLeadNote(leadId, noteText)

    notifTitle = 'Bank Transfer Initiated 🏦'
    notifMessage = `Client notified bank transfer for: ${snapshot.quoteVersion?.quoteGroup?.title || snapshot.snapshotJson?.quoteTitle}`
    notifType = 'INFO'
    notifActionRequired = true
  } else {
    throwHttp(400, 'Invalid feedback action')
  }

  await repo.createNotification({
    ...(await getAssignedUserTarget(snapshot.quoteVersion?.quoteGroup?.leadId)),
    title: notifTitle,
    message: notifMessage,
    category: 'PROPOSAL',
    type: notifType,
    isActionRequired: notifActionRequired,
    linkUrl: `/proposalanalytics/${snapshot.id}`
  })

  return { success: true }
}

const ALLOWED_RECEIPT_MIMES = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
}
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024 // 10 MB

const uploadReceipt = async (token, { dataUrl } = {}) => {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)

  if (!dataUrl || typeof dataUrl !== 'string') {
    throwHttp(400, 'File data is required.')
  }

  const match = dataUrl.match(/^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/)
  if (!match) {
    throwHttp(400, 'Invalid file data.')
  }

  const safeExt = ALLOWED_RECEIPT_MIMES[match[1].toLowerCase()]
  if (!safeExt) {
    throwHttp(400, 'Only JPG, PNG, WEBP, or GIF receipt images are allowed.')
  }

  const base64Data = match[2]
  if (Math.floor((base64Data.length * 3) / 4) > MAX_RECEIPT_BYTES) {
    throwHttp(413, 'Receipt image must be 10 MB or smaller.')
  }

  const buffer = Buffer.from(base64Data, 'base64')
  if (!buffer.length || buffer.length > MAX_RECEIPT_BYTES) {
    throwHttp(413, 'Receipt image must be 10 MB or smaller.')
  }

  const fs = require('fs')
  const path = require('path')
  const PHOTO_UPLOAD_DIR = path.join(process.cwd(), 'uploads', 'photos')
  
  if (!fs.existsSync(PHOTO_UPLOAD_DIR)) {
    fs.mkdirSync(PHOTO_UPLOAD_DIR, { recursive: true })
  }

  const randomName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`
  const filePath = path.join(PHOTO_UPLOAD_DIR, randomName)

  await fs.promises.writeFile(filePath, buffer)

  const fileUrl = `/api/photos/file/${randomName}`
  return { fileUrl }
}

const analyzeScreenshot = async (screenshotUrl) => {
  if (!genAI || !screenshotUrl) return null

  try {
    const fs = require('fs')
    const path = require('path')
    const filename = path.basename(screenshotUrl)
    const filePath = path.join(process.cwd(), 'uploads', 'photos', filename)

    if (!fs.existsSync(filePath)) {
      return { legit: false, confidence: 'low', reason: 'Receipt file not found on disk.' }
    }

    const data = await fs.promises.readFile(filePath)
    const mimeType = filename.endsWith('.png') ? 'image/png' 
      : filename.endsWith('.webp') ? 'image/webp'
      : filename.endsWith('.gif') ? 'image/gif'
      : 'image/jpeg'

    const now = new Date()
    const currentUTC = now.toISOString()
    let currentIST = ''
    try {
      currentIST = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
    } catch (e) {
      currentIST = now.toLocaleString()
    }

    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' })
    const prompt = `Analyze this payment receipt/screenshot for a booking transaction. 
Perform the following checks:
1. Does this look like a legitimate transaction confirmation receipt or bank transfer confirmation page? Or does it look like a fake generator, blank image, or unrelated photo?
   Note: The current system date and time is:
   - UTC: ${currentUTC}
   - Indian Standard Time (IST): ${currentIST}
   When checking if the transaction date is in the future, compare it against this current system date and time (taking timezone differences into account, such as UTC vs. IST). A transaction date that is today or in the past is valid and should NOT be flagged as in the future.
2. Extract the transaction amount.
3. Extract the transaction reference/UTR number.
4. Extract the date/time of transaction.
5. Check if the payment destination/receiver matches MistyVisuals.

Respond in raw JSON format (do not wrap in markdown block fences). Use exactly this schema:
{
  "legit": true/false,
  "confidence": "high" | "medium" | "low",
  "reason": "A concise explanation of why it is deemed legit or fake/suspicious.",
  "extractedAmount": number or null,
  "extractedTxnId": "string" or null,
  "extractedDate": "string" or null
}`

    const result = await model.generateContent([
      { text: prompt },
      { inlineData: { data: data.toString('base64'), mimeType } }
    ])

    const responseText = result.response.text()
    const cleaned = responseText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim()
    return JSON.parse(cleaned)
  } catch (err) {
    console.error('Error analyzing screenshot with Gemini:', err)
    return { legit: false, confidence: 'low', reason: `AI analysis failed: ${err.message}` }
  }
}

const handleRazorpayWebhook = async ({ body, rawBody, signature }) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET
  if (!secret) return { success: true, message: 'Webhook secret not configured, skipping.' }

  const expectedSignature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  const sigBuf = Buffer.from(String(signature || ''), 'utf8')
  const expBuf = Buffer.from(expectedSignature, 'utf8')
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
     throwHttp(400, 'Invalid signature')
  }

  const { event, payload } = body
  if (event === 'payment_link.paid') {
     const paymentLink = payload.payment_link && payload.payment_link.entity
     if (!paymentLink || !paymentLink.notes) return { success: true }

     const { token, tierId } = paymentLink.notes
     if (token) {
        const snapshot = await repo.getProposalByToken(token).catch(() => null)
        if (snapshot) {
           const version = await repo.getQuoteVersionById(snapshot.quoteVersionId)
           if (version && version.status !== QuoteStatus.ACCEPTED && version.status !== 'SUPERSEDED') {
               const whLeadId = snapshot.quoteVersion?.quoteGroup?.leadId || version.quoteGroup?.leadId
               const whGroupId = snapshot.quoteVersion?.quoteGroupId || version.quoteGroupId
               const acceptedGroupId = await getAcceptedQuoteGroupIdForLead(whLeadId)
               if (acceptedGroupId && whGroupId && Number(acceptedGroupId) !== Number(whGroupId)) {
                 return { success: true }
               }
               await finalizePaidQuoteConversion({
                 snapshot,
                 version,
                 tierId,
                 source: 'razorpay',
                 overrideReasonPrefix: 'Client selected (via Webhook)',
                 activityMetadata: { notes: 'Lead converted via Razorpay payment. Project auto-created.', log_type: 'activity' },
               })
           }
        }
     }
  }

  return { success: true }
}

const applyProjectRevision = async (versionId, auth) => {
  assertAdminAuth(auth, 'Only administrators can apply project revisions directly')
  const { prisma } = require('./prisma')
  const idNum = Number(versionId)
  const version = await repo.getQuoteVersionById(idNum)
  if (!version) throwHttp(404, 'Quote version not found')
  await assertNoOtherAcceptedGroup(version.quoteGroup?.leadId, version.quoteGroupId)

  // Update status of this quote version to ACCEPTED since it is the new active revision
  await repo.updateQuoteVersion(idNum, { status: 'ACCEPTED' })

  // Mark all other versions in the same group as SUPERSEDED
  await prisma.quoteVersion.updateMany({
    where: {
      quoteGroupId: Number(version.quoteGroupId),
      id: { not: idNum },
      status: { in: ['ACCEPTED', 'ADVANCE_AWAITING'] }
    },
    data: { status: 'SUPERSEDED' }
  })

  // Synchronize the active project with this accepted revision
  const { syncProjectFromQuote } = require('../../utils/syncProjectFromQuote')
  const syncResult = await syncProjectFromQuote(idNum)
  return { success: true, ...syncResult }
}

const updateViewDuration = async (token, viewId, seconds) => {
  const snapshot = await repo.getProposalByToken(token).catch(() => null)
  if (!snapshot) return { success: false }
  const updated = await repo.updateViewDuration(viewId, seconds, snapshot.id)
  return { success: Boolean(updated) }
}

module.exports = {
  createQuoteGroup,
  listQuoteGroups,
  deleteQuoteGroup,
  createQuoteVersion,
  listQuoteVersions,
  getQuoteVersion,
  deleteQuoteVersion,
  updateQuoteGroup,
  updateQuoteVersion,
  updateDraft,
  addPricingItems,
  calculatePricing,
  addNegotiation,
  listNegotiations,
  submitForApproval,
  approveVersion,
  rejectVersion,
  sendQuote,
  updateQuoteExpiry,
  getProposalSnapshot,
  trackProposalView,
  updateViewDuration,
  acceptProposal,
  confirmPayment,
  requestAddons,
  provideFeedback,
  handleRazorpayWebhook,
  generatePaymentLink,
  uploadReceipt,
  applyProjectRevision
}

/**
 * Generate a Razorpay payment link on-demand for an ADVANCE_AWAITING proposal.
 * Called when the client clicks "Continue to Pay Advance" — not at signing time.
 */
async function generatePaymentLink(token) {
  const snapshot = await repo.getProposalByToken(token)
  await ensureProposalAccessible(snapshot)

  const version = await repo.getQuoteVersionById(snapshot.quoteVersionId)
  const draft = version.draftDataJson || {}

  // Only valid for proposals awaiting advance payment
  if (version.status !== 'ADVANCE_AWAITING') {
    const err = new Error('Payment link is only available for proposals awaiting advance')
    err.statusCode = 400
    throw err
  }

  const tierId = draft.selectedTierId || draft.tiers?.[0]?.id || null
  const pricing = resolveQuotePricing({
    draftData: draft,
    salesOverridePrice: version.salesOverridePrice ?? snapshot.snapshotJson?.salesOverridePrice,
    targetPrice: version.targetPrice ?? snapshot.snapshotJson?.targetPrice,
  })
  const baseAmount = pricing.final_price

  if (baseAmount <= 0) {
    const err = new Error('This proposal is not eligible for online payment')
    err.statusCode = 400
    throw err
  }

  // Use the first milestone % from the quote's paymentSchedule.
  // Falls back to 25 if no schedule is defined (legacy quotes).
  const firstMilestone = Array.isArray(draft.paymentSchedule) && draft.paymentSchedule.length > 0
    ? Number(draft.paymentSchedule[0].percentage)
    : 25
  const advanceFraction = (isNaN(firstMilestone) || firstMilestone <= 0 ? 25 : firstMilestone) / 100
  const advanceBase = Math.round(baseAmount * advanceFraction)
  const afterGst = Math.round(advanceBase * 1.18)
  const amountInPaise = afterGst * 100

  if (
    draft.paymentUrl &&
    draft.paymentLinkAmountPaise === amountInPaise &&
    (draft.paymentLinkTierId || '') === (tierId || '')
  ) {
    return { paymentUrl: draft.paymentUrl }
  }

  const rzp = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID || '',
    key_secret: process.env.RAZORPAY_KEY_SECRET || ''
  })

  const fe = process.env.FRONTEND_URL || 'http://localhost:3000'
  const coupleNames = draft.hero?.coupleNames || snapshot.quoteVersion?.quoteGroup?.leadId || 'Client'

  const link = await rzp.paymentLink.create({
    amount: amountInPaise, // in paise
    currency: 'INR',
    accept_partial: false,
    description: `${draft.paymentSchedule?.[0]?.label || 'Advance'} for ${snapshot.quoteVersion?.quoteGroup?.title || snapshot.snapshotJson?.quoteTitle}`,
    customer: { name: String(coupleNames) },
    notes: {
      token: token,
      tierId: tierId || ''
    },
    notify: { sms: false, email: false },
    reminder_enable: false,
    callback_url: `${fe}/p/${token}?payment=success&tierId=${tierId || ''}`,
    callback_method: 'get'
  })

  await repo.updateDraft(version.id, {
    ...draft,
    paymentUrl: link.short_url,
    paymentLinkAmountPaise: amountInPaise,
    paymentLinkTierId: tierId || '',
  }).catch(() => {})

  return { paymentUrl: link.short_url }
}

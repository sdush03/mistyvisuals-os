const controller = require('./quotation.controller')
const schema = require('./quotation.schema')
const { pool } = require('../../db')

function extractRoles(auth) {
  return Array.isArray(auth?.roles) ? auth.roles : auth?.role ? [auth.role] : []
}

async function resolveQuoteLeadId(req) {
  const urlPath = (req.raw?.url || req.url || '').split('?')[0]
  if (req.params?.leadId) return Number(req.params.leadId)
  if (urlPath === '/api/quote-groups' || urlPath === '/quote-groups') {
    return req.body?.leadId ? Number(req.body.leadId) : null
  }
  if (req.params?.groupId || urlPath.includes('/quote-groups/')) {
    const groupId = Number(req.params?.groupId || req.params?.id)
    if (!groupId) return null
    const r = await pool.query('SELECT lead_id FROM quote_groups WHERE id = $1', [groupId])
    return r.rows.length ? r.rows[0].lead_id : undefined
  }
  if (urlPath.includes('/quote-versions/') && req.params?.id) {
    const versionId = Number(req.params.id)
    if (!versionId) return null
    const r = await pool.query(
      `SELECT qg.lead_id
       FROM quote_versions qv
       JOIN quote_groups qg ON qg.id = qv.quote_group_id
       WHERE qv.id = $1`,
      [versionId]
    )
    return r.rows.length ? r.rows[0].lead_id : undefined
  }
  return null
}

function authorizeQuotationRoute({ adminOnly = false } = {}) {
  return async (req, reply) => {
    const auth = req.auth
    if (!auth) {
      return reply.code(401).send({ error: 'Not authenticated' })
    }
    const isAdmin = extractRoles(auth).includes('admin')
    if (adminOnly) {
      if (!isAdmin) {
        return reply.code(403).send({ error: 'Access denied: Admin role required' })
      }
      return
    }
    if (isAdmin) return

    const leadId = await resolveQuoteLeadId(req)
    if (leadId === undefined) {
      return reply.code(404).send({ error: 'Quote record not found' })
    }
    if (!leadId) {
      return reply.code(403).send({ error: 'Access denied' })
    }

    const accessRes = await pool.query(
      `SELECT l.assigned_user_id, p.project_manager_id, p.creative_director_id
       FROM leads l
       LEFT JOIN projects p ON p.lead_id = l.id
       WHERE l.id = $1
       ORDER BY p.created_at DESC NULLS LAST
       LIMIT 1`,
      [Number(leadId)]
    )
    if (!accessRes.rows.length) {
      return reply.code(404).send({ error: 'Lead not found' })
    }
    const row = accessRes.rows[0]
    const hasAccess =
      row.assigned_user_id === auth.sub ||
      row.project_manager_id === auth.sub ||
      row.creative_director_id === auth.sub
    if (!hasAccess) {
      return reply.code(403).send({ error: 'Access denied: You are not assigned to this quote' })
    }
  }
}

async function quotationRoutes(fastify) {
  const ownerGuard = authorizeQuotationRoute()
  const adminGuard = authorizeQuotationRoute({ adminOnly: true })

  fastify.post('/quote-groups', { preHandler: ownerGuard, schema: schema.createQuoteGroup }, controller.createQuoteGroup)
  fastify.get('/leads/:leadId/quote-groups', { preHandler: ownerGuard, schema: { params: schema.leadIdParam, querystring: schema.paginationQuery } }, controller.listQuoteGroups)
  fastify.patch('/quote-groups/:id', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.updateQuoteGroup } }, controller.updateQuoteGroup)
  fastify.delete('/quote-groups/:id', { preHandler: ownerGuard, schema: { params: schema.idParam } }, controller.deleteQuoteGroup)

  fastify.post('/quote-groups/:groupId/versions', { preHandler: ownerGuard, schema: { params: schema.groupIdParam, ...schema.createQuoteVersion } }, controller.createQuoteVersion)
  fastify.get('/quote-groups/:groupId/versions', { preHandler: ownerGuard, schema: { params: schema.groupIdParam, querystring: schema.paginationQuery } }, controller.listQuoteVersions)
  fastify.get('/quote-versions/:id', { preHandler: ownerGuard, schema: { params: schema.idParam } }, controller.getQuoteVersion)
  fastify.patch('/quote-versions/:id', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.updateQuoteVersion } }, controller.updateQuoteVersion)
  fastify.delete('/quote-versions/:id', { preHandler: ownerGuard, schema: { params: schema.idParam } }, controller.deleteQuoteVersion)

  fastify.patch('/quote-versions/:id/draft', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.draftAutosave } }, controller.updateDraft)

  fastify.post('/quote-versions/:id/pricing-items', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.addPricingItems } }, controller.addPricingItems)
  fastify.post('/quote-versions/:id/calculate', { preHandler: ownerGuard, schema: { params: schema.idParam } }, controller.calculatePricing)

  fastify.post('/quote-versions/:id/negotiations', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.negotiationCreate } }, controller.addNegotiation)
  fastify.get('/quote-versions/:id/negotiations', { preHandler: ownerGuard, schema: { params: schema.idParam, querystring: schema.paginationQuery } }, controller.listNegotiations)

  fastify.post('/quote-versions/:id/submit', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.submitVersion } }, controller.submitVersion)
  fastify.post('/quote-versions/:id/approve', { preHandler: adminGuard, schema: { params: schema.idParam, ...schema.approveVersion } }, controller.approveVersion)
  fastify.post('/quote-versions/:id/reject', { preHandler: adminGuard, schema: { params: schema.idParam, ...schema.rejectVersion } }, controller.rejectVersion)

  fastify.post('/quote-versions/:id/send', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.sendVersion } }, controller.sendVersion)
  fastify.patch('/quote-versions/:id/expiry', { preHandler: ownerGuard, schema: { params: schema.idParam, ...schema.updateQuoteExpiry } }, controller.updateQuoteExpiry)
  fastify.post('/quote-versions/:id/apply-project-revision', { preHandler: adminGuard }, controller.applyProjectRevision)


  fastify.get('/proposals/:token', controller.getProposal)
  fastify.post('/proposals/:token/view', controller.viewProposal)
  fastify.post('/proposals/:token/view-duration', controller.viewDuration)
  fastify.post('/proposals/:token/accept', controller.acceptProposal)
  fastify.post('/proposals/:token/payment-link', controller.generatePaymentLink)
  fastify.post('/proposals/:token/confirm-payment', controller.confirmPayment)
  fastify.post('/proposals/:token/request-addons', controller.requestAddons)
  fastify.post('/proposals/:token/feedback', controller.provideFeedback)
  fastify.post('/proposals/:token/upload-receipt', controller.uploadReceipt)

  // Agreement PDF download
  const { generateAgreementPdf } = require('./agreement-pdf')
  fastify.get('/proposals/:token/agreement-pdf', async (req, reply) => {
    await generateAgreementPdf(req.params.token, reply)
  })
  
  fastify.post('/webhooks/razorpay', controller.handleRazorpayWebhook)
}

module.exports = quotationRoutes

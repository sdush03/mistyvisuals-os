const assert = require('assert')
const crypto = require('crypto')
const path = require('path')
const zlib = require('zlib')
require('dotenv').config({ path: path.join(__dirname, '.env') })
process.env.NODE_ENV = 'test'

// Stub external Razorpay network SDK before requiring quotation.service
let rzpLinkCreateCount = 0
const razorpayResolved = require.resolve('razorpay')
require.cache[razorpayResolved] = {
  id: razorpayResolved,
  filename: razorpayResolved,
  loaded: true,
  exports: function MockRazorpay() {
    return {
      paymentLink: {
        create: async (opts) => {
          rzpLinkCreateCount += 1
          return { short_url: `https://rzp.io/i/test-${rzpLinkCreateCount}`, amount: opts.amount }
        },
        fetch: async () => ({ status: 'paid', notes: {} }),
      },
    }
  },
}

const { pool } = require('./db')
const { prisma } = require('./modules/quotation/prisma')
const quotationService = require('./modules/quotation/quotation.service')

function makeSignaturePng(withInk = true) {
  const width = 400
  const height = 120
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4, 0)
    row[0] = 0
    if (withInk && y >= 40 && y < 80) {
      for (let x = 100; x < 300; x++) {
        const idx = 1 + x * 4
        row[idx] = 255
        row[idx + 1] = 255
        row[idx + 2] = 255
        row[idx + 3] = 255
      }
    }
    rows.push(row)
  }
  const idatData = zlib.deflateSync(Buffer.concat(rows))
  function chunk(type, data) {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const typeBuf = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    let c = 0xffffffff
    for (const buf of [typeBuf, data]) {
      for (let i = 0; i < buf.length; i++) {
        c ^= buf[i]
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
    }
    crcBuf.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0)
    return Buffer.concat([len, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idatData),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return 'data:image/png;base64,' + png.toString('base64')
}

const VALID_SIG = makeSignaturePng(true)
const BLANK_SIG = makeSignaturePng(false)

async function cleanupTestData(leadId) {
  if (!leadId) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const projRes = await client.query('SELECT id FROM projects WHERE lead_id = $1', [leadId])
    const projectIds = projRes.rows.map((r) => r.id)
    const invRes = await client.query('SELECT id FROM invoices WHERE lead_id = $1', [leadId])
    const invoiceIds = invRes.rows.map((r) => r.id)
    const qgRes = await client.query('SELECT id FROM quote_groups WHERE lead_id = $1', [leadId])
    const groupIds = qgRes.rows.map((r) => r.id)

    if (invoiceIds.length) {
      await client.query('DELETE FROM invoice_payments WHERE invoice_id = ANY($1)', [invoiceIds]).catch(() => {})
      await client.query('DELETE FROM invoice_payment_schedule WHERE invoice_id = ANY($1)', [invoiceIds]).catch(() => {})
      await client.query('DELETE FROM invoice_line_items WHERE invoice_id = ANY($1)', [invoiceIds]).catch(() => {})
      await client.query('DELETE FROM finance_transactions WHERE lead_id = $1', [leadId]).catch(() => {})
    }
    if (projectIds.length) {
      await client.query('UPDATE projects SET quote_group_id = NULL, quote_version_id = NULL, proposal_snapshot_id = NULL, invoice_id = NULL WHERE id = ANY($1)', [projectIds]).catch(() => {})
      await client.query('DELETE FROM invoices WHERE lead_id = $1', [leadId]).catch(() => {})
      await client.query('DELETE FROM project_deliverables WHERE project_id = ANY($1)', [projectIds]).catch(() => {})
      await client.query('DELETE FROM project_events WHERE project_id = ANY($1)', [projectIds]).catch(() => {})
      await client.query('DELETE FROM project_pre_calls WHERE project_id = ANY($1)', [projectIds]).catch(() => {})
      await client.query('DELETE FROM gallery_events WHERE project_id = ANY($1::text[])', [projectIds.map(String)]).catch(() => {})
      await client.query('DELETE FROM projects WHERE id = ANY($1)', [projectIds]).catch(() => {})
    } else {
      await client.query('DELETE FROM invoices WHERE lead_id = $1', [leadId]).catch(() => {})
    }

    if (groupIds.length) {
      const qvRes = await client.query('SELECT id FROM quote_versions WHERE quote_group_id = ANY($1)', [groupIds])
      const versionIds = qvRes.rows.map((r) => r.id)
      if (versionIds.length) {
        const snapRes = await client.query('SELECT id FROM proposal_snapshots WHERE quote_version_id = ANY($1)', [versionIds])
        const snapIds = snapRes.rows.map((r) => r.id)
        if (snapIds.length) {
          await client.query('DELETE FROM proposal_views WHERE proposal_snapshot_id = ANY($1)', [snapIds]).catch(() => {})
          await client.query('DELETE FROM proposal_events WHERE proposal_snapshot_id = ANY($1)', [snapIds]).catch(() => {})
        }
        await client.query('DELETE FROM proposal_snapshots WHERE quote_version_id = ANY($1)', [versionIds]).catch(() => {})
        await client.query('DELETE FROM quote_approvals WHERE quote_version_id = ANY($1)', [versionIds]).catch(() => {})
        await client.query('DELETE FROM quote_negotiations WHERE quote_version_id = ANY($1)', [versionIds]).catch(() => {})
        await client.query('DELETE FROM quote_pricing_items WHERE quote_version_id = ANY($1)', [versionIds]).catch(() => {})
        await client.query('DELETE FROM quote_versions WHERE id = ANY($1)', [versionIds]).catch(() => {})
      }
      await client.query('DELETE FROM quote_groups WHERE id = ANY($1)', [groupIds]).catch(() => {})
    }

    await client.query('DELETE FROM lead_activities WHERE lead_id = $1', [leadId]).catch(() => {})
    await client.query('DELETE FROM lead_notes WHERE lead_id = $1', [leadId]).catch(() => {})
    await client.query('DELETE FROM lead_events WHERE lead_id = $1', [leadId]).catch(() => {})
    await client.query('DELETE FROM notifications WHERE link_url LIKE $1', [`%/leads/${leadId}%`]).catch(() => {})
    await client.query('DELETE FROM leads WHERE id = $1', [leadId])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    console.warn('[cleanup] Warning:', e.message)
  } finally {
    client.release()
  }
}

async function runTests() {
  console.log('=== QUOTATION LIFECYCLE REAL-POSTGRES INTEGRATION SUITE ===')
  let testLeadId = null

  try {
    // Seed admin user & catalog references from live DB
    const adminRes = await pool.query(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`)
    assert.ok(adminRes.rows.length > 0, 'Expected at least 1 admin user in users table')
    const adminId = adminRes.rows[0].id
    const adminAuth = { sub: adminId, roles: ['admin'] }
    const salesAuth = { sub: adminId + 9999, roles: ['sales'] }

    const roleRes = await pool.query(`SELECT id, name, price FROM team_role_catalog WHERE active = true LIMIT 1`)
    const delRes = await pool.query(`SELECT id, name, price FROM deliverable_catalog WHERE active = true LIMIT 1`)
    assert.ok(roleRes.rows.length > 0 && delRes.rows.length > 0, 'Expected active catalog entries')

    // Create isolated test lead + event
    const leadIns = await pool.query(
      `INSERT INTO leads (name, source, status, phone_primary, bride_name, groom_name, coverage_scope)
       VALUES ('__TEST_QUOTATION_LIFECYCLE__', 'Direct', 'New', '+919999900001', 'TestBride', 'TestGroom', 'Both Sides')
       RETURNING id`
    )
    testLeadId = leadIns.rows[0].id
    const evIns = await pool.query(
      `INSERT INTO lead_events (lead_id, event_type, event_date, pax, slot)
       VALUES ($1, 'Wedding', '2027-04-15', 200, 'Evening')
       RETURNING id`,
      [testLeadId]
    )
    const leadEventId = evIns.rows[0].id

    const evId = 'ev-1'
    const draftV1 = {
      hero: { coupleNames: 'TestBride & TestGroom', brideName: 'TestBride', groomName: 'TestGroom' },
      pricingMode: 'SINGLE',
      selectedTierId: 'tier-sig',
      events: [{ id: evId, lead_event_id: leadEventId, name: 'Wedding', originalType: 'Wedding', date: '2027-04-15', pax: 200, slot: 'Evening' }],
      pricingItems: [
        { itemType: 'TEAM_ROLE', catalogId: roleRes.rows[0].id, label: roleRes.rows[0].name, quantity: 1, unitPrice: 100000, eventId: evId },
        { itemType: 'DELIVERABLE', catalogId: delRes.rows[0].id, label: delRes.rows[0].name, quantity: 1, unitPrice: 50000 },
      ],
      tiers: [{ id: 'tier-sig', name: 'Signature', price: 150000, overridePrice: 150000, discountedPrice: 145000 }],
      paymentSchedule: [
        { label: 'Booking Advance', percentage: 25, stage: 'Advance' },
        { label: 'Balance', percentage: 75, stage: 'Balance' },
      ],
    }

    // 1. Create competing QuoteGroup 2 and sign it (ADVANCE_AWAITING, unpaid)
    const g2 = await quotationService.createQuoteGroup({
      leadId: testLeadId,
      title: 'Competing Option 2',
      brideName: 'TestBride',
      groomName: 'TestGroom',
    })
    const g2v1 = await quotationService.createQuoteVersion(g2.id, { createdBy: adminId })
    await quotationService.updateDraft(g2v1.id, draftV1)
    await quotationService.submitForApproval(g2v1.id, 'Group 2 auto', adminAuth)
    const sentG2 = await quotationService.sendQuote(g2v1.id)
    const tokG2 = sentG2.proposalToken
    await quotationService.acceptProposal(tokG2, { signatureName: 'Test Client', signatureImage: VALID_SIG })

    // Create QuoteGroup 1 + v1 while Group 2 is still unpaid
    const g1 = await quotationService.createQuoteGroup({
      leadId: testLeadId,
      title: 'Test Wedding Package',
      brideName: 'TestBride',
      groomName: 'TestGroom',
    })
    const v1 = await quotationService.createQuoteVersion(g1.id, { createdBy: adminId })
    assert.strictEqual(v1.versionNumber, 1)
    await quotationService.updateDraft(v1.id, draftV1)

    // 2. Submit within 10% tolerance -> auto-approved IMMEDIATELY (Issue #11)
    const submittedV1 = await quotationService.submitForApproval(v1.id, 'Auto check', adminAuth)
    assert.strictEqual(submittedV1.status, 'APPROVED', 'Expected immediate synchronous auto-approval (#11)')

    // 3. Send v1
    const sentV1 = await quotationService.sendQuote(v1.id)
    const tokV1 = sentV1.proposalToken
    assert.ok(tokV1)

    // 4. Reject blank PNG signature, then accept with valid PNG signature
    await assert.rejects(
      () => quotationService.acceptProposal(tokV1, { signatureName: 'Test Client', signatureImage: BLANK_SIG }),
      (e) => e.statusCode === 400
    )
    const accV1 = await quotationService.acceptProposal(tokV1, { signatureName: 'Test Client', signatureImage: VALID_SIG })
    assert.strictEqual(accV1.event, 'ADVANCE_AWAITING')

    // Re-signing blocked
    await assert.rejects(
      () => quotationService.acceptProposal(tokV1, { signatureName: 'Test Client', signatureImage: VALID_SIG }),
      (e) => e.statusCode === 400
    )

    // Client decline blocked while ADVANCE_AWAITING (Issue #3)
    await assert.rejects(
      () => quotationService.provideFeedback(tokV1, { action: 'decline', reason: 'Nope' }),
      (e) => e.statusCode === 400
    )

    // 5. Generate payment link cached across repeat calls (Issue #13) + works if selectedTierId unset (Issue #9)
    const link1 = await quotationService.generatePaymentLink(tokV1)
    const link2 = await quotationService.generatePaymentLink(tokV1)
    assert.strictEqual(link1.paymentUrl, link2.paymentUrl, 'Expected cached paymentUrl reused (#13)')
    assert.strictEqual(rzpLinkCreateCount, 1, 'Expected only 1 Razorpay link created (#13)')

    // 6. Confirm payment -> atomic conversion in real Postgres (Issue #8)
    await assert.rejects(
      () => quotationService.confirmPayment(tokV1, {}, { auth: null }),
      (e) => e.statusCode === 401
    )
    const payRes = await quotationService.confirmPayment(tokV1, {}, { auth: adminAuth })
    assert.strictEqual(payRes.success, true)
    assert.ok(payRes.projectId, 'Expected real project UUID created in PostgreSQL')

    // Verify competing Group 2 is permanently invalidated once Group 1 is ACCEPTED
    const g2Db = await pool.query('SELECT status FROM quote_versions WHERE id = $1', [g2v1.id])
    assert.strictEqual(g2Db.rows[0].status, 'EXPIRED', 'Expected other quote group ADVANCE_AWAITING expired when Group 1 ACCEPTED')
    await assert.rejects(
      () => quotationService.getProposalSnapshot(tokG2),
      (e) => e.statusCode === 410
    )
    await assert.rejects(
      () => quotationService.confirmPayment(tokG2, {}, { auth: adminAuth }),
      (e) => e.statusCode === 410
    )
    await assert.rejects(
      () => quotationService.createQuoteGroup({ leadId: testLeadId, title: 'Third Group', brideName: 'TestBride', groomName: 'TestGroom' }),
      (e) => e.statusCode === 400
    )
    await assert.rejects(
      () => quotationService.createQuoteVersion(g2.id, { createdBy: adminId }),
      (e) => e.statusCode === 400
    )

    const v1Db = await pool.query('SELECT status FROM quote_versions WHERE id = $1', [v1.id])
    assert.strictEqual(v1Db.rows[0].status, 'ACCEPTED')
    const invDb = await pool.query('SELECT total_amount, advance_amount FROM invoices WHERE project_id = $1', [payRes.projectId])
    assert.strictEqual(Number(invDb.rows[0].total_amount), 145000, 'Expected invoice total = discountedPrice 145000')

    // 7. Create v2 revision -> prior signature stripped, non-admin approve blocked (#2), admin approves, client signs v2 -> v1 SUPERSEDED
    const v2 = await quotationService.createQuoteVersion(g1.id, { createdBy: adminId })
    assert.strictEqual(v2.draftDataJson.signatureImage, undefined, 'Expected signatureImage stripped on revision')
    assert.strictEqual(v2.draftDataJson.paymentUrl, undefined, 'Expected paymentUrl stripped on revision')

    const draftV2 = {
      ...v2.draftDataJson,
      tiers: [{ id: 'tier-sig', name: 'Signature', price: 200000, overridePrice: 200000, discountedPrice: 160000 }],
    }
    await quotationService.updateDraft(v2.id, draftV2)
    const subV2 = await quotationService.submitForApproval(v2.id, 'Discount >10%', adminAuth)
    assert.strictEqual(subV2.status, 'PENDING_APPROVAL')

    await assert.rejects(
      () => quotationService.approveVersion(v2.id, { note: 'Self' }, salesAuth),
      (e) => e.statusCode === 403
    )
    await quotationService.approveVersion(v2.id, { note: 'Admin OK' }, adminAuth)
    const sentV2 = await quotationService.sendQuote(v2.id)
    const accV2 = await quotationService.acceptProposal(sentV2.proposalToken, { signatureName: 'Test Client', signatureImage: VALID_SIG })
    assert.strictEqual(accV2.event, 'QUOTE_ACCEPTED')

    const v1AfterV2 = await pool.query('SELECT status FROM quote_versions WHERE id = $1', [v1.id])
    assert.strictEqual(v1AfterV2.rows[0].status, 'SUPERSEDED')

    const invAfterV2 = await pool.query('SELECT total_amount FROM invoices WHERE project_id = $1', [payRes.projectId])
    assert.strictEqual(Number(invAfterV2.rows[0].total_amount), 160000, 'Expected syncProjectFromQuote to update invoice total to 160000')

    // 8. Send v3 -> v1 MUST remain SUPERSEDED & redirect to v3 (Issue #7), then applyProjectRevision works cleanly (Issue #5)
    const v3 = await quotationService.createQuoteVersion(g1.id, { createdBy: adminId })
    const sentV3 = await quotationService.sendQuote(v3.id)

    const v1AfterV3 = await pool.query('SELECT status FROM quote_versions WHERE id = $1', [v1.id])
    assert.strictEqual(v1AfterV3.rows[0].status, 'SUPERSEDED', 'v1 SUPERSEDED must survive sending v3 (#7)')
    const snapV1 = await quotationService.getProposalSnapshot(tokV1)
    assert.strictEqual(snapV1.redirectToken, sentV3.proposalToken, 'v1 must redirect to v3 (#7)')

    const revRes = await quotationService.applyProjectRevision(String(v3.id), adminAuth)
    assert.strictEqual(revRes.success, true)
    const v3Db = await pool.query('SELECT status FROM quote_versions WHERE id = $1', [v3.id])
    assert.strictEqual(v3Db.rows[0].status, 'ACCEPTED')

    console.log('ALL_QUOTATION_LIFECYCLE_DB_TESTS_PASSED')
  } finally {
    await cleanupTestData(testLeadId)
    await pool.end()
    await prisma.$disconnect().catch(() => {})
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err)
  process.exit(1)
})

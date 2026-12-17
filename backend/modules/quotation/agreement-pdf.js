/**
 * agreement-pdf.js
 *
 * Generates a branded service agreement PDF using PDFKit.
 * All data is pulled from the proposal snapshot (same token the client uses).
 */

const PDFDocument = require('pdfkit')
const repo = require('./quotation.repository')
const fs = require('fs')
const path = require('path')
const { sortTeamRoles } = require('../../utils/sortTeamRoles')

const formatINR = (v) => 'Rs. ' + Number(v || 0).toLocaleString('en-IN')
const fmtDate = (d) => {
  if (!d) return 'TBD'
  const str = String(d)
  if (str.startsWith('2099-01-01') || str.includes('2099-01-01')) return 'TBD'
  const parsed = new Date(d)
  if (Number.isNaN(parsed.getTime())) return d

  const y = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' })
  const m = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', month: '2-digit' })
  const day = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', day: '2-digit' })
  if (`${y}-${m}-${day}` === '2099-01-01') return 'TBD'

  return parsed.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Reverse personalized event name back to base type */
const normalizeEventName = (ev) => {
  if (ev.originalType) return ev.originalType.replace(/\s*\([^)]*\)/gi, '').trim()
  const name = (ev.name || 'Event').trim()
  const match = name.match(/^.+?'s\s+(.+)$/i)
  return match ? match[1].trim() : name
}

/** Build array of full-text team lines like ["2 Candid Photographers", "1 Cinematographer"] */
const buildTeamLines = (ev, pricingItems) => {
  const crewForEvent = (pricingItems || []).filter(
    i => i.eventId === ev.id && i.itemType === 'TEAM_ROLE' && Number(i.quantity) > 0
  )
  if (crewForEvent.length === 0) return ['—']
  const roleMap = {}
  crewForEvent.forEach(item => {
    const label = (item.label || 'Crew').trim()
    roleMap[label] = (roleMap[label] || 0) + Number(item.quantity)
  })
  return sortTeamRoles(Object.entries(roleMap), ([label]) => label).map(([label, qty]) => {
    const plural = qty > 1 ? pluralize(label) : label
    return `${qty} ${plural}`
  })
}

/** Helper to parse Base64 data URIs or raw Base64 strings into Buffers for PDFKit */
const resolveImageInput = (imgSrc) => {
  if (!imgSrc || typeof imgSrc !== 'string') return null
  const src = imgSrc.trim()
  if (src.startsWith('data:image/')) {
    try {
      const base64Data = src.replace(/^data:image\/\w+;base64,/, '')
      return Buffer.from(base64Data, 'base64')
    } catch (e) {
      return src
    }
  }
  if (/^[A-Za-z0-9+/=]+$/.test(src) && src.length > 50) {
    try {
      return Buffer.from(src, 'base64')
    } catch (e) {
      return src
    }
  }
  return src
}

/** Simple pluralization for crew role names */
const pluralize = (word) => {
  const w = word.trim()
  if (/s$/i.test(w) && !/ss$/i.test(w)) return w
  return w + 's'
}

async function generateAgreementPdf(token, reply) {
  const snapshot = await repo.getProposalByToken(token)
  if (!snapshot) {
    reply.code(404).send({ error: 'Proposal not found' })
    return
  }

  const json = snapshot.snapshotJson || {}
  const liveDraft = snapshot.quoteVersion?.draftDataJson || {}
  // Merge liveDraft on top of draftData to ensure we have the absolutely latest signed terms and signature
  const draft = { ...(json.draftData || {}), ...liveDraft }
  const hero = draft.hero || {}

  // ── Client / Package info ──
  const bride = (hero.brideName || hero.bride_name || draft.brideName || draft.bride_name || '').trim()
  const groom = (hero.groomName || hero.groom_name || draft.groomName || draft.groom_name || '').trim()
  const leadName = (hero.leadName || hero.lead_name || draft.leadName || draft.lead_name || '').trim()
  const coupleNames = (hero.coupleNames || hero.couple_names || draft.coupleNames || draft.couple_names || '').trim()
  const clientName = coupleNames || (bride && groom ? `${bride} & ${groom}` : leadName) || 'Client'

  const tiers = draft.tiers || []
  let activeTier = tiers.find(t => t.isPopular) || tiers[0] || {}
  if (draft.pricingMode === 'SINGLE' || draft.selectedTierId) {
    activeTier = tiers.find(t => t.id === draft.selectedTierId) || activeTier
  }
  const tierName = activeTier.name || 'Essential'
  const originalPrice = Number(activeTier.overridePrice ?? activeTier.price ?? snapshot.salesOverridePrice ?? snapshot.targetPrice ?? 0)
  const hasDiscount = activeTier.discountedPrice != null && activeTier.discountedPrice > 0
  const discountedPrice = hasDiscount ? Number(activeTier.discountedPrice) : null

  const paymentSchedule = draft.paymentSchedule || []
  const pricingItems = draft.pricingItems || []
  const events = Array.isArray(draft.events) ? [...draft.events] : []
  events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
  const todayStr = fmtDate(draft.agreementSignedAt || new Date())

  // ── Build PDF ──
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 60, bottom: 60, left: 55, right: 55 },
    bufferPages: true,
    info: {
      Title: `Misty Visuals – Service Agreement – ${clientName}`,
      Author: 'Misty Visuals Pvt Ltd',
    },
  })

  // Buffer entire PDF in memory, then send as complete response
  const chunks = []
  doc.on('data', (chunk) => chunks.push(chunk))
  const pdfReady = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right
  const accent = '#1a1a2e'

  // ── Header ──
  const startY = doc.y;
  
  // Right side text
  doc.fontSize(9).font('Helvetica-Bold').fillColor('#111').text('Misty Visuals Pvt Ltd', doc.page.margins.left, startY, { align: 'right', width: pageW })
  doc.moveDown(0.2)
  doc.fontSize(8).font('Helvetica').fillColor('#555')
    .text('415 (Basement), Sector 40', { align: 'right', width: pageW })
    .text('Gurugram - 122001', { align: 'right', width: pageW })
    .text('GST - 06AANCM7903Q1ZQ', { align: 'right', width: pageW })
    .text('+91 756 000 8899', { align: 'right', width: pageW })
    .text('contact@mistyvisuals.com', { align: 'right', width: pageW })
  
  const rightBottom = doc.y;

  // Left side: logo and quote
  doc.x = doc.page.margins.left;
  doc.y = startY;
  const logoPath = path.resolve(__dirname, '../../../frontend/public/logo_black.png')
  if (fs.existsSync(logoPath)) {
    doc.image(logoPath, { width: 86 })
    doc.moveDown(0.2)
  } else {
    doc.fontSize(18).font('Helvetica-Bold').fillColor(accent).text('MISTY VISUALS')
  }
  
  const leftBottom = doc.y;
  
  doc.y = Math.max(leftBottom, rightBottom) + 15;

  // Thin line
  doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.margins.left + pageW, doc.y).strokeColor('#ddd').lineWidth(0.5).stroke()
  doc.moveDown(2)
  
  doc.fontSize(18).font('Helvetica-Bold').fillColor('#111').text('Service Agreement', { align: 'center' })
  doc.moveDown(1.2)
  doc.fontSize(9.5).font('Helvetica').fillColor('#333').text(`Agreement Date:  ${todayStr}`, { align: 'left' })
  doc.moveDown(1)

  // ── Helpers ──
  const sectionTitle = (text) => {
    doc.moveDown(1)
    doc.fontSize(12).font('Helvetica-Bold').fillColor(accent).text(text)
    doc.moveDown(0.3)
  }

  const bodyText = (text) => {
    doc.fontSize(9.5).font('Helvetica').fillColor('#333').text(text, { lineGap: 3.5 })
  }

  // Load Roboto font for Rupees
  const fontPath = path.resolve(__dirname, '../../../backend/assets/Roboto-Regular.ttf')
  if (fs.existsSync(fontPath)) {
    doc.registerFont('RupeeFont', fontPath)
  }

  const { pool } = require('../../db')
  const leadId = snapshot.quoteVersion?.quoteGroup?.leadId
  let leadRecord = null
  if (leadId) {
    const res = await pool.query('SELECT name, bride_name, groom_name, phone_primary FROM leads WHERE id = $1', [leadId])
    leadRecord = res.rows[0]
  }

  const lName = leadRecord?.name || leadName || 'Client';
  const lPhone = leadRecord?.phone_primary || draft.clientPhone || hero.clientPhone || hero.phone || '';
  const lBride = leadRecord?.bride_name || bride;
  const lGroom = leadRecord?.groom_name || groom;
  
  const clientStr = lPhone ? `${lName} (${lPhone})` : lName;

  // ── Parties ──
  sectionTitle('Parties')
  bodyText(`Service Provider:  Misty Visuals Pvt Ltd`)
  bodyText(`Client:  ${clientStr}`)
  
  if (lBride && lGroom) {
    const coupleStr = lPhone ? `${lBride} & ${lGroom} (${lPhone})` : `${lBride} & ${lGroom}`;
    bodyText(`Couple:  ${coupleStr}`)
  }
  
  bodyText(`Package:  The ${tierName} Experience`)
  
  const drawAmountLine = (label, amt, { includeGst = true, isNegative = false } = {}) => {
    const formattedAmt = `${Number(amt).toLocaleString('en-IN')}${includeGst ? ' (+ 18% GST)' : ''}`
    const prefix = isNegative ? '- ' : ''
    const startX = doc.x;
    const startY = doc.y;
    
    doc.fontSize(9.5).font('Helvetica').fillColor('#333')
    doc.text(label, startX, startY, { continued: false })
    const labelWidth = doc.widthOfString(label)
    
    if (fs.existsSync(fontPath)) {
      let curX = startX + labelWidth
      if (prefix) {
        doc.fontSize(9.5).font('Helvetica').text(prefix, curX, startY, { continued: false })
        curX += doc.widthOfString(prefix)
      }
      doc.fontSize(10).font('RupeeFont').text('₹', curX, startY - 3, { continued: false })
      const rupeeWidth = doc.widthOfString('₹') + 1
      doc.fontSize(9.5).font('Helvetica').text(formattedAmt, curX + rupeeWidth, startY, { continued: false })
    } else {
      doc.font('Helvetica').text(`${prefix}Rs. ` + formattedAmt, startX + labelWidth, startY, { continued: false })
    }
    
    doc.y = startY + doc.currentLineHeight() + 3.5;
    doc.x = startX;
  }
  
  if (hasDiscount && discountedPrice) {
    drawAmountLine(`Total Cost of Production:  `, originalPrice, { includeGst: false })
    if (originalPrice > discountedPrice) {
      drawAmountLine(`${activeTier.discountLabel || 'Package Discount'}:  `, originalPrice - discountedPrice, { includeGst: false, isNegative: true })
    }
    drawAmountLine(`Final Price:  `, discountedPrice, { includeGst: true })
  } else {
    drawAmountLine(`Final Price:  `, originalPrice, { includeGst: true })
  }

  // ── Events Schedule ──
  if (events.length > 0) {
    doc.moveDown(0.5)
    sectionTitle('Event Schedule')
    
    // 4-column layout: Date (+ timing), Event, Venue (+ pax), Team
    const colWidths = [pageW * 0.22, pageW * 0.18, pageW * 0.32, pageW * 0.28]
    const headers = ['Date', 'Event', 'Venue', 'Team']
    const tableX = doc.page.margins.left

    const drawTableHeader = () => {
      let rowY = doc.y
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#555')
      headers.forEach((h, i) => {
        let x = tableX
        for (let j = 0; j < i; j++) x += colWidths[j]
        doc.text(h, x, rowY, { width: colWidths[i], continued: false })
      })
      doc.y = rowY + 13
      doc.moveTo(tableX, doc.y).lineTo(tableX + pageW, doc.y).strokeColor('#ddd').lineWidth(0.3).stroke()
      doc.moveDown(0.3)
    }

    drawTableHeader()

    events.forEach((ev) => {
      const timing = ev.time || ev.slot || ''
      const pax = ev.pax || ev.guestCount || ''
      const venue = ev.location || ev.venue || '—'
      const teamLines = buildTeamLines(ev, pricingItems)

      // Estimate row height before rendering
      const estimatedRowHeight = Math.max(28, teamLines.length * 12 + 10)
      if (doc.y + estimatedRowHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage()
        drawTableHeader()
      }

      let rowY = doc.y
      const col0X = tableX
      const col1X = tableX + colWidths[0]
      const col2X = tableX + colWidths[0] + colWidths[1]
      const col3X = tableX + colWidths[0] + colWidths[1] + colWidths[2]

      // Date & Timing
      doc.fontSize(8.5).font('Helvetica').fillColor('#333')
      doc.text(fmtDate(ev.date), col0X, rowY, { width: colWidths[0] - 5 })
      if (timing) {
         doc.fontSize(7.5).fillColor('#888')
         doc.text(timing, col0X, doc.y, { width: colWidths[0] - 5 })
      }
      const maxYAfterDate = doc.y

      // Event
      doc.fontSize(8.5).font('Helvetica').fillColor('#333')
      doc.text(normalizeEventName(ev), col1X, rowY, { width: colWidths[1] - 5 })
      const maxYAfterEvent = doc.y

      // Venue & Pax
      const venueOptions = { width: colWidths[2] - 5 }
      if (ev.locationLink) {
         venueOptions.link = ev.locationLink
      }
      doc.fontSize(8.5).font('Helvetica').fillColor(ev.locationLink ? '#2563eb' : '#333')
      doc.text(venue, col2X, rowY, venueOptions)
      if (pax) {
         doc.fontSize(7.5).fillColor('#888')
         doc.text(`${pax} pax`, col2X, doc.y, { width: colWidths[2] - 5 })
      }
      const maxYAfterVenue = doc.y

      // Team
      doc.fontSize(8.5).font('Helvetica').fillColor('#333')
      teamLines.forEach((tl, idx) => {
         doc.text(tl, col3X, idx === 0 ? rowY : doc.y, { width: colWidths[3] })
      })
      const maxYAfterTeam = doc.y

      doc.y = Math.max(maxYAfterDate, maxYAfterEvent, maxYAfterVenue, maxYAfterTeam) + 7
    })
    
    doc.x = doc.page.margins.left
  }

  // ── Deliverables ──
  const deliverables = (pricingItems || []).filter(i => i.itemType === 'DELIVERABLE' && Number(i.quantity) > 0)
  if (deliverables.length > 0) {
    if (doc.y + 100 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage()
    } else {
      doc.moveDown(0.8)
    }
    sectionTitle('Deliverables Included')
    deliverables.forEach(d => {
      const qty = Number(d.quantity)
      const label = d.label || 'Deliverable'
      const plural = qty > 1 ? pluralize(label) : label
      
      let labelFormatted = label
      if (qty > 1) labelFormatted = `${qty} ${plural}`
      
      const timelineStr = d.deliveryTimeline ? ` (${d.deliveryTimeline})` : ''
      doc.fontSize(9.5).font('Helvetica').fillColor('#333').text(`${labelFormatted}${timelineStr}`, { align: 'left', lineGap: 3.5 })
    })
  }

  // ── Payment Structure ──
  if (paymentSchedule.length > 0) {
    const tableNeededHeight = 40 + (paymentSchedule.length * 16) + 30
    if (doc.y + tableNeededHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage()
    } else {
      doc.moveDown(1)
    }
    sectionTitle('Payment Structure')
    
    const payHeaders = ['Stage', 'Percentage']
    const pTableX = doc.page.margins.left
    const pColWidths = [pageW * 0.35, pageW * 0.20]
    
    doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#555')
    const headY = doc.y
    doc.text(payHeaders[0], pTableX, headY, { width: pColWidths[0], continued: false })
    doc.text(payHeaders[1], pTableX + pColWidths[0], headY, { width: pColWidths[1] })
    doc.y = headY + 13
    doc.moveTo(pTableX, doc.y).lineTo(pTableX + pColWidths[0] + pColWidths[1], doc.y).strokeColor('#ddd').lineWidth(0.3).stroke()
    doc.moveDown(0.3)

    paymentSchedule.forEach(s => {
      const rowY = doc.y
      doc.fontSize(9).font('Helvetica').fillColor('#333')
      doc.text(s.label, pTableX, rowY, { width: pColWidths[0] })
      doc.text(`${s.percentage}%`, pTableX + pColWidths[0], rowY, { width: pColWidths[1] })
      doc.y = rowY + 15
    })
    
    doc.x = doc.page.margins.left

    doc.moveDown(0.3)
    doc.fontSize(8.5).font('Helvetica-Oblique').fillColor('#666')
      .text('Venue day payment must be completed on the first day of the event. Late payments will delay delivery of all final deliverables.', { align: 'left', lineGap: 3 })
  }

  // ── Terms ──
  doc.addPage()
  doc.fontSize(12).font('Helvetica-Bold').fillColor(accent).text('Terms & Conditions')
  
  let isFirstTerm = true;
  const termSection = (title, bullets) => {
    // Height estimation for orphan prevention
    const estimatedHeight = 25 + (bullets.length * 14)
    if (doc.y + estimatedHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage()
    } else if (!isFirstTerm) {
      doc.moveDown(0.7)
    } else {
      doc.moveDown(0.3)
      isFirstTerm = false;
    }
    doc.fontSize(9.5).font('Helvetica-Bold').fillColor(accent).text(title)
    doc.moveDown(0.15)
    doc.fontSize(9).font('Helvetica').fillColor('#333')
    doc.list(bullets, { 
      bulletRadius: 1.5,
      textIndent: 12,
      bulletIndent: 0,
      lineGap: 2.5,
      align: 'justify'
    })
  }

  const { AGREEMENT_TERMS } = require('./agreement-terms')
  const termsToRender = (draft.agreementTerms && Array.isArray(draft.agreementTerms))
    ? draft.agreementTerms
    : AGREEMENT_TERMS

  const stripHtml = (str) => str.replace(/<[^>]*>?/gm, '')

  termsToRender.forEach(term => {
    const cleanItems = term.items.map(stripHtml)
    termSection(`${term.n}. ${term.title}`, cleanItems)
  })

  // ── Special Conditions (additionalTerms) ──
  const additionalTerms = draft.additionalTerms || []
  const validAdditional = Array.isArray(additionalTerms)
    ? additionalTerms.filter(t => typeof t === 'string' && t.trim() !== '')
    : []
  if (validAdditional.length > 0) {
    const nextNum = termsToRender.length + 1
    termSection(`${nextNum}. Special Conditions`, validAdditional.map(stripHtml))
  }

  // ── Signature block ──
  if (doc.y + 140 > doc.page.height - doc.page.margins.bottom) {
    doc.addPage()
  } else {
    doc.moveDown(1.2)
    doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.margins.left + pageW, doc.y).strokeColor('#ddd').lineWidth(0.5).stroke()
    doc.moveDown(0.8)
  }

  const halfW = pageW / 2 - 20
  const sigStartY = doc.y

  // Studio side (Left)
  doc.fontSize(9).font('Helvetica-Bold').fillColor('#111').text('For Misty Visuals Pvt Ltd', doc.page.margins.left, sigStartY, { width: halfW })
  
  // Client side (Right) - Text
  const rightX = doc.page.margins.left + halfW + 40
  doc.fontSize(9).font('Helvetica-Bold').fillColor('#111').text(`Client: ${clientName}`, rightX, sigStartY, { width: halfW })
  
  // Calculate signature image dimensions
  let maxSigWidth = halfW > 150 ? 150 : halfW;
  let maxSigHeight = 50;
  let signatureYEnd = sigStartY + 70; // default space without image
  let imageYStart = sigStartY + 15;
  
  // Left Side (Admin)
  let adminCurrentY = imageYStart;

  // Fetch owner signature dynamically to override any historical or incorrect admin signatures
  let ownerSig = null
  try {
    const res = await pool.query(
      "SELECT name, signature_image, signature_image_dark FROM users WHERE email = 'dushyant@mistyvisuals.com' OR role = 'admin' ORDER BY CASE WHEN email = 'dushyant@mistyvisuals.com' THEN 0 ELSE 1 END, id LIMIT 1"
    )
    if (res.rows.length > 0) ownerSig = res.rows[0]
  } catch (e) {}

  const resolvedAdminSigName = ownerSig ? ownerSig.name : (draft.adminSignatureName || 'Dushyant Saini')
  const rawAdminSigImage = ownerSig ? (ownerSig.signature_image_dark || ownerSig.signature_image) : (draft.adminSignatureImageDark || draft.adminSignatureImage)
  const resolvedAdminSigImage = resolveImageInput(rawAdminSigImage)

  if (resolvedAdminSigImage) {
    try {
      doc.image(resolvedAdminSigImage, doc.page.margins.left, adminCurrentY, { fit: [maxSigWidth, maxSigHeight], align: 'left' })
      adminCurrentY += maxSigHeight + 10;
    } catch (e) {}
  }
  if (resolvedAdminSigName) {
    if (resolvedAdminSigImage) {
      doc.fontSize(10).font('Times-Italic').fillColor('#555').text(`By ${resolvedAdminSigName}`, doc.page.margins.left, adminCurrentY, { width: halfW })
      adminCurrentY += 15;
    } else {
      doc.fontSize(12).font('Times-Italic').fillColor('#4f46e5').text(resolvedAdminSigName, doc.page.margins.left, adminCurrentY, { width: halfW })
      adminCurrentY += 30;
    }
  }

  // Right Side (Client)
  const rawSigImage = draft.signatureImageDark || draft.signatureImage
  const isLightOnlySignature = !draft.signatureImageDark && Boolean(draft.signatureImage)
  const pdfSigImage = resolveImageInput(rawSigImage)
  let currentY = imageYStart;

  if (pdfSigImage) {
    try {
      if (isLightOnlySignature) {
        // Historical white-ink-only PNGs would be invisible on white paper without a dark backing
        doc.save().roundedRect(rightX, currentY, maxSigWidth, maxSigHeight, 4).fill('#171717').restore()
      }
      doc.image(pdfSigImage, rightX, currentY, { fit: [maxSigWidth, maxSigHeight], align: 'left' })
      currentY += maxSigHeight + 10;
    } catch (e) {
      console.warn('[agreement-pdf] Failed to render client signature image:', e?.message || e)
    }
  }

  if (draft.signatureName) {
    if (pdfSigImage) {
      doc.fontSize(10).font('Times-Italic').fillColor('#555').text(`By ${draft.signatureName}`, rightX, currentY, { width: halfW })
      currentY += 15;
    } else {
      doc.fontSize(12).font('Times-Italic').fillColor('#4f46e5').text(draft.signatureName, rightX, currentY, { width: halfW })
      currentY += 30;
    }
  }

  signatureYEnd = Math.max(currentY + 5, adminCurrentY + 5, sigStartY + 60);
  
  // Use a fixed Y for the horizontal lines based on whatever took up more space
  const linesY = Math.max(signatureYEnd, sigStartY + 60);

  // Draw Left Line & Subtext
  doc.moveTo(doc.page.margins.left, linesY).lineTo(doc.page.margins.left + halfW - 10, linesY).strokeColor('#bbb').lineWidth(0.5).stroke()
  doc.fontSize(8).font('Helvetica').fillColor('#888').text('Authorised Signatory', doc.page.margins.left, linesY + 5, { width: halfW })

  // Draw Right Line & Subtext
  doc.moveTo(rightX, linesY).lineTo(rightX + halfW - 10, linesY).strokeColor('#bbb').lineWidth(0.5).stroke()
  doc.fontSize(8).font('Helvetica').fillColor('#888').text('Client Signature', rightX, linesY + 5, { width: halfW })

  // ── Footer ──
  const pageCount = doc.bufferedPageRange().count
  for (let i = 0; i < pageCount; i++) {
    doc.switchToPage(i)
    
    // Temporarily remove bottom margin to prevent footer from triggering an auto-page-break
    const originalBottomMargin = doc.page.margins.bottom
    doc.page.margins.bottom = 0

    doc.fontSize(7).font('Helvetica').fillColor('#aaa').text(
      `© 2019 Misty Visuals Pvt Ltd | GSTIN: 06AANCM7903Q1ZQ | 415, Sector-40, Gurgaon | contact@mistyvisuals.com | Page ${i + 1} of ${pageCount}`, 
      doc.page.margins.left, 
      doc.page.height - 35, 
      { align: 'center', width: pageW, lineBreak: false }
    )

    // Restore bottom margin
    doc.page.margins.bottom = originalBottomMargin
  }

  doc.end()

  // Wait for PDF to finish, then send as complete response
  const pdfBuffer = await pdfReady
  const safeClientName = clientName.replace(/[^a-zA-Z0-9]/g, '_') || 'Client'
  reply
    .type('application/pdf')
    .header('Content-Disposition', `attachment; filename="MistyVisuals_Agreement_${safeClientName}.pdf"`)
    .send(pdfBuffer)
}

module.exports = { generateAgreementPdf }

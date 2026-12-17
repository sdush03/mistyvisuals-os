/**
 * Shared quote-to-project / invoice / client-portal pricing resolution.
 *
 * Only Display Price (`tier.overridePrice ?? tier.price`, or `salesOverridePrice` /
 * `targetPrice` for non-tiered quotes) and explicit Discounted Price
 * (`tier.discountedPrice`) are carried downstream.
 *
 * Internal `calculatedPrice` (item-level sum / sales suggestion) is intentionally
 * never carried forward into projects, invoices, proforma, or the client portal.
 */

function toPositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function parseJsonObject(value) {
  if (!value) return {}
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return typeof value === 'object' ? value : {}
}

function resolveQuotePricing({
  draftData = null,
  salesOverridePrice = null,
  targetPrice = null,
  leadAmountQuoted = null,
  leadDiscountedAmount = null,
  fallbackTitle = null,
} = {}) {
  const draft = parseJsonObject(draftData)
  const tiers = Array.isArray(draft.tiers) ? draft.tiers : []

  const activeTierId =
    draft.selectedTierId ||
    tiers.find((t) => t && t.isPopular)?.id ||
    tiers[0]?.id
  const tier =
    (activeTierId ? tiers.find((t) => t && t.id === activeTierId) : null) ||
    tiers[0] ||
    null

  if (tier) {
    const displayPrice =
      toPositiveNumber(tier.overridePrice) ??
      toPositiveNumber(tier.price) ??
      toPositiveNumber(salesOverridePrice) ??
      toPositiveNumber(targetPrice) ??
      toPositiveNumber(leadAmountQuoted) ??
      0

    const rawDiscounted = toPositiveNumber(tier.discountedPrice)
    const finalPrice = rawDiscounted ?? displayPrice
    const effectiveDisplay = displayPrice > 0 ? displayPrice : finalPrice
    const discountAmount = Math.max(0, effectiveDisplay - finalPrice)
    const hasDiscount = discountAmount > 0

    return {
      display_price: effectiveDisplay,
      total_cost_of_production: effectiveDisplay,
      discounted_price: finalPrice,
      final_price: finalPrice,
      discount_amount: discountAmount,
      discount_label: hasDiscount ? (tier.discountLabel || 'Package Discount') : null,
      has_discount: hasDiscount,
      tier_name: tier.name || fallbackTitle || 'Contract Package',
    }
  }

  const displayPrice =
    toPositiveNumber(salesOverridePrice) ??
    toPositiveNumber(targetPrice) ??
    toPositiveNumber(leadAmountQuoted) ??
    0
  const rawDiscounted = toPositiveNumber(leadDiscountedAmount)
  const finalPrice = rawDiscounted ?? displayPrice
  const effectiveDisplay = displayPrice > 0 ? displayPrice : finalPrice
  const discountAmount = Math.max(0, effectiveDisplay - finalPrice)
  const hasDiscount = discountAmount > 0

  return {
    display_price: effectiveDisplay,
    total_cost_of_production: effectiveDisplay,
    discounted_price: finalPrice,
    final_price: finalPrice,
    discount_amount: discountAmount,
    discount_label: hasDiscount ? 'Package Discount' : null,
    has_discount: hasDiscount,
    tier_name: fallbackTitle || 'Signed Package',
  }
}

async function resolveProjectQuotePricing(db, project, invoice = null) {
  if (!project) return null

  // 1. Proposal Snapshot (exact signed package)
  if (project.proposal_snapshot_id) {
    try {
      const snapRes = await db.query(
        `SELECT snapshot_json FROM proposal_snapshots WHERE id = $1`,
        [project.proposal_snapshot_id]
      )
      if (snapRes.rows.length) {
        const sJson = parseJsonObject(snapRes.rows[0].snapshot_json)
        const resolved = resolveQuotePricing({
          draftData: sJson.draftData || sJson.draft_data || {},
          salesOverridePrice: sJson.salesOverridePrice,
          targetPrice: sJson.targetPrice,
          fallbackTitle: sJson.quoteTitle || 'Signed Package',
        })
        if (resolved.display_price > 0 || resolved.final_price > 0) {
          return resolved
        }
      }
    } catch (err) {
      // Fall through to quote_version / lead
    }
  }

  // 2. Quote Version (never falling back to calculated_price)
  if (project.quote_version_id) {
    try {
      const qvRes = await db.query(
        `SELECT sales_override_price, target_price, draft_data_json FROM quote_versions WHERE id = $1`,
        [project.quote_version_id]
      )
      if (qvRes.rows.length) {
        const qv = qvRes.rows[0]
        const resolved = resolveQuotePricing({
          draftData: qv.draft_data_json || {},
          salesOverridePrice: qv.sales_override_price,
          targetPrice: qv.target_price,
          fallbackTitle: 'Contract Package',
        })
        if (resolved.display_price > 0 || resolved.final_price > 0) {
          return resolved
        }
      }
    } catch (err) {
      // Fall through to lead
    }
  }

  // 3. Lead pricing synced from quotation
  if (project.lead_id) {
    try {
      const leadRes = await db.query(
        `SELECT amount_quoted, discounted_amount FROM leads WHERE id = $1`,
        [project.lead_id]
      )
      if (leadRes.rows.length) {
        const row = leadRes.rows[0]
        const resolved = resolveQuotePricing({
          leadAmountQuoted: row.amount_quoted,
          leadDiscountedAmount: row.discounted_amount,
          fallbackTitle: 'Signed Package',
        })
        if (resolved.display_price > 0 || resolved.final_price > 0) {
          return resolved
        }
      }
    } catch (err) {
      // Fall through to invoice
    }
  }

  // 4. Manual / invoice-only fallback (never synthesize a discount from subtotal vs total)
  if (invoice) {
    const total = Number(invoice.total_amount || 0)
    if (total > 0) {
      return {
        display_price: total,
        total_cost_of_production: total,
        discounted_price: total,
        final_price: total,
        discount_amount: 0,
        discount_label: null,
        has_discount: false,
        tier_name: 'Signed Package',
      }
    }
  }

  return null
}

function buildInvoiceLineItemsFromPricing(pricing) {
  if (!pricing || !(pricing.display_price > 0 || pricing.final_price > 0)) {
    return []
  }
  const labelBase = String(pricing.tier_name || 'Contract Package').trim()
  const description = /package|experience/i.test(labelBase)
    ? labelBase
    : `${labelBase} Package`

  const items = [
    {
      description,
      amount: pricing.display_price,
      quantity: 1,
    },
  ]

  if (pricing.discount_amount > 0) {
    items.push({
      description: pricing.discount_label || 'Package Discount',
      amount: -pricing.discount_amount,
      quantity: 1,
    })
  }

  return items
}

module.exports = {
  toPositiveNumber,
  parseJsonObject,
  resolveQuotePricing,
  resolveProjectQuotePricing,
  buildInvoiceLineItemsFromPricing,
}

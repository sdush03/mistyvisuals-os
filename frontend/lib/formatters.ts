export function formatINR(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return ''
  const num = Number(value)
  if (Number.isNaN(num)) return ''
  return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
}

/**
 * Parse any timestamp value into a proper Date object.
 * No manual offset correction needed — db.js forces `SET TIME ZONE 'UTC'`
 * so all timestamps from the API are true UTC. The `timeZone: 'Asia/Kolkata'`
 * option on Intl/toLocaleString handles the UTC → IST conversion natively.
 */
function toDate(value: string | number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function isFarFuturePlaceholder(value: string | number | Date | null | undefined): boolean {
  if (!value) return false
  if (value instanceof Date) {
    return value.getUTCFullYear() === 2099 && value.getUTCMonth() === 0 && value.getUTCDate() === 1
  }
  const str = String(value)
  if (str.startsWith('2099-01-01') || str.includes('2099-01-01')) return true
  
  const parsed = new Date(value)
  if (!Number.isNaN(parsed.getTime())) {
    const utcYear = parsed.getUTCFullYear()
    const utcMonth = parsed.getUTCMonth()
    const utcDate = parsed.getUTCDate()
    if (utcYear === 2099 && utcMonth === 0 && utcDate === 1) return true
    
    const kolkataYear = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' })
    const kolkataMonth = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', month: '2-digit' })
    const kolkataDay = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata', day: '2-digit' })
    if (`${kolkataYear}-${kolkataMonth}-${kolkataDay}` === '2099-01-01') return true
  }
  return false
}

export function formatDate(value: string | number | Date | null | undefined): string {
  if (!value) return ''
  if (isFarFuturePlaceholder(value)) return 'TBA'
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

export function formatTime(value: string | number | Date | null | undefined): string {
  if (!value) return ''
  if (isFarFuturePlaceholder(value)) return ''
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) return ''
  return date
    .toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
    .toLowerCase()
}

export function formatDateTime(value: string | number | Date | null | undefined): string {
  if (isFarFuturePlaceholder(value)) return 'TBA'
  const datePart = formatDate(value)
  const timePart = formatTime(value)
  if (!datePart && !timePart) return ''
  if (!timePart) return datePart
  if (!datePart) return timePart
  return `${datePart} ${timePart}`
}

export function formatDurationSeconds(
  value: number | string | null | undefined,
  empty = '0m'
): string {
  if (value === null || value === undefined || value === '') return empty
  const total = Number(value)
  if (!Number.isFinite(total) || total <= 0) return empty
  const totalMinutes = Math.round(total / 60)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes - days * 60 * 24) / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`)
  return parts.join(' ')
}
export function formatTimeStr(val: string | null | undefined): string {
  if (!val) return ''
  const v = val.trim()
  // Check if AM/PM already exists to prevent double formatting
  if (v.toUpperCase().includes(' AM') || v.toUpperCase().includes(' PM')) return v
  
  // Handle ranges
  if (v.includes(' - ')) {
    return v.split(' - ').map(s => formatTimeStr(s)).join(' - ')
  }
  
  const parts = v.split(':')
  if (parts.length < 2) return v
  
  let h = parseInt(parts[0], 10)
  if (isNaN(h)) return v
  
  // Take first 2 digits of the second part as minutes
  const m = parts[1].substring(0, 2).padStart(2, '0')
  
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12
  if (h === 0) h = 12
  
  return `${h}:${m} ${ampm}`
}

export function toISTDateInput(value: Date | string | number = new Date()): string {
  if (isFarFuturePlaceholder(value)) return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export function toISTMonthInput(value: Date | string | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).format(date)
}

export function toISTISOString(value: Date | string | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const formatted = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date)
  return `${formatted.replace(' ', 'T')}+05:30`
}

export function toISTDatetimeLocalInput(value: Date | string | number | null | undefined): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : ''
  const formatted = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
  return formatted.replace(' ', 'T')
}

export function formatProposalLink(token: string | null | undefined): string {
  if (!token) return ''
  if (typeof window === 'undefined') return `/p/${token}`
  
  const origin = window.location.origin
  // Keep local development origins intact
  if (
    origin.includes('localhost') ||
    origin.includes('127.0.0.1') ||
    origin.includes('192.168.') ||
    origin.includes('0.0.0.0')
  ) {
    return `${origin}/p/${token}`
  }
  
  // Replace subdomains like os.mistyvisuals.com with the main site www.mistyvisuals.com
  return `https://www.mistyvisuals.com/p/${token}`
}

/**
 * Strips bride and groom names or couple prefix from an event title (e.g. "Mahek & Shivansh's Welcome" -> "Welcome")
 */
export function cleanEventName(
  rawName?: string | null,
  brideName?: string | null,
  groomName?: string | null,
  leadName?: string | null
): string {
  if (!rawName) return ''
  let name = String(rawName).trim()
  if (!name) return ''

  const cleanTokens = (str?: string | null): string[] => {
    if (!str) return []
    const trimmed = str.trim()
    if (!trimmed) return []
    const first = trimmed.split(/\s+/)[0]
    return Array.from(new Set([trimmed, first])).filter(Boolean)
  }

  const brideTokens = cleanTokens(brideName)
  const groomTokens = cleanTokens(groomName)
  const leadTokens = cleanTokens(leadName)

  // 1. Try stripping combined patterns like "Bride & Groom's ", "Bride and Groom's "
  const allBride = [...brideTokens, ...leadTokens]
  const allGroom = [...groomTokens, ...leadTokens]

  for (const b of allBride) {
    for (const g of allGroom) {
      if (b.toLowerCase() === g.toLowerCase()) continue
      const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const bEsc = escape(b)
      const gEsc = escape(g)
      const comboRegex1 = new RegExp(`^${bEsc}\\s*(?:&|and)\\s*${gEsc}(?:'s|’s|s)?\\s*[:-]?\\s*`, 'i')
      const comboRegex2 = new RegExp(`^${gEsc}\\s*(?:&|and)\\s*${bEsc}(?:'s|’s|s)?\\s*[:-]?\\s*`, 'i')
      name = name.replace(comboRegex1, '').replace(comboRegex2, '')
    }
  }

  // 2. Try stripping individual name tokens: "Bride's ", "Groom's ", "Bride - ", etc.
  for (const token of [...brideTokens, ...groomTokens, ...leadTokens]) {
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const tEsc = escape(token)
    const singleRegex = new RegExp(`^${tEsc}(?:'s|’s|s)?\\s*[:-]?\\s*`, 'i')
    name = name.replace(singleRegex, '')
  }

  // 3. Generic fallback: if string starts with "Name's " or "Name & Name's "
  name = name.replace(/^[^'’]+['’]s\s+/i, '')

  name = name.trim()
  return name || String(rawName).trim()
}

/**
 * Returns a Google Maps search URL for a given venue, or null if the venue is blank or a placeholder (e.g. TBD).
 */
const URL_REGEX = /https?:\/\/[^\s<>"]+/i

export function getVenueDisplayLabel(
  venue?: string | null,
  fallback = 'View on Map'
): string {
  if (!venue) return ''
  const raw = String(venue).trim()
  if (!raw) return ''
  const stripped = raw
    .replace(URL_REGEX, '')
    .replace(/^[\s|,\-—]+|[\s|,\-—]+$/g, '')
    .trim()
  return stripped || (URL_REGEX.test(raw) ? fallback : raw)
}

export function getGoogleMapsUrl(
  venue?: string | null,
  cityName?: string | null
): string | null {
  const venueStr = venue ? String(venue).trim() : ''
  const cityStr = cityName ? String(cityName).trim() : ''

  // Direct URL pasted in venue or address/city field (e.g. WhatsApp / Google Maps share link)
  const venueUrlMatch = venueStr.match(URL_REGEX)
  if (venueUrlMatch) return venueUrlMatch[0]
  const cityUrlMatch = cityStr.match(URL_REGEX)
  if (cityUrlMatch) return cityUrlMatch[0]

  if (!venueStr) return null
  const lower = venueStr.toLowerCase()

  // Ignore placeholder / unconfirmed venues
  if (
    lower === 'tbd' ||
    lower.startsWith('tbd,') ||
    lower.startsWith('tbd -') ||
    lower.startsWith('tbd ') ||
    lower === 'not decided' ||
    lower === 'to be decided' ||
    lower === 'pending' ||
    lower === 'n/a' ||
    lower === 'none'
  ) {
    return null
  }

  // If venue doesn't already include the city, append city for better Google Maps search accuracy
  const hasCityAlready = cityStr && lower.includes(cityStr.toLowerCase())
  const searchQuery = cityStr && !hasCityAlready
    ? `${venueStr}, ${cityStr}`
    : venueStr

  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(searchQuery)}`
}



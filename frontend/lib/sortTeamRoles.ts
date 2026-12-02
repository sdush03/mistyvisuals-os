/**
 * Canonical chronology for team roles across the entire application
 * (quotations, agreements, agreement PDFs, project overviews, catalogs, etc.):
 *
 * 1. Candid Photographer
 * 2. Cinematographer
 * 3. Traditional Photographer
 * 4. Traditional Videographer
 * 5. Aerial Videographer
 * 6. Content Creator
 * 7. Video Editor
 * ...any other non-assistant roles
 * Last: Assistants (any role containing "assistant")
 */

export function getTeamRoleRank(roleName: string | null | undefined): number {
  const n = String(roleName || '').trim().toLowerCase()
  if (!n) return 500
  if (/\bassistant(s)?\b/i.test(n) || n.includes('assistant')) return 1000
  if (n.startsWith('candid photographer')) return 1
  if (n.startsWith('cinematographer')) return 2
  if (n.startsWith('traditional photographer')) return 3
  if (n.startsWith('traditional videographer')) return 4
  if (n.startsWith('aerial videographer') || n.startsWith('drone')) return 5
  if (n.startsWith('content creator')) return 6
  if (n.startsWith('video editor')) return 7
  return 100
}

function defaultNameExtractor<T>(item: T): string {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  const obj = item as Record<string, unknown>
  return String(obj.role ?? obj.label ?? obj.name ?? '')
}

export function compareTeamRoles<T>(
  a: T,
  b: T,
  getName: (item: T) => string = defaultNameExtractor
): number {
  const rankDiff = getTeamRoleRank(getName(a)) - getTeamRoleRank(getName(b))
  if (rankDiff !== 0) return rankDiff
  return 0
}

export function sortTeamRoles<T>(
  items: readonly T[] | null | undefined,
  getName: (item: T) => string = defaultNameExtractor
): T[] {
  if (!Array.isArray(items)) return []
  return [...items].sort((a, b) => compareTeamRoles(a, b, getName))
}

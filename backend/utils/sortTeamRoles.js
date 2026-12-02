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

function getTeamRoleRank(roleName) {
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

function defaultNameExtractor(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  return item.role || item.label || item.name || ''
}

function compareTeamRoles(a, b, getName = defaultNameExtractor) {
  const nameA = getName(a)
  const nameB = getName(b)
  const rankDiff = getTeamRoleRank(nameA) - getTeamRoleRank(nameB)
  if (rankDiff !== 0) return rankDiff
  return 0
}

function sortTeamRoles(items, getName = defaultNameExtractor) {
  if (!Array.isArray(items)) return []
  return [...items].sort((a, b) => compareTeamRoles(a, b, getName))
}

module.exports = {
  getTeamRoleRank,
  compareTeamRoles,
  sortTeamRoles,
}

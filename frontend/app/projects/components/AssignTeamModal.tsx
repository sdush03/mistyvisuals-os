'use client'

import { useState, useEffect, useMemo } from 'react'
import type { UserOption, AgreedTeamRole, TeamAssignment, OperationalRoleOption } from './types'
import { VALID_ROLES } from './types'
import { sortTeamRoles } from '@/lib/sortTeamRoles'

interface Props {
  eventId: string
  eventLabel?: string | null
  initialRole?: string | null
  agreedTeam?: AgreedTeamRole[] | null
  existingAssignments?: TeamAssignment[]
  operationalRoles?: OperationalRoleOption[]
  onClose: () => void
  onSuccess: () => void
}

export default function AssignTeamModal({
  eventId,
  eventLabel,
  initialRole,
  agreedTeam,
  existingAssignments = [],
  operationalRoles = [],
  onClose,
  onSuccess,
}: Props) {
  const [users, setUsers] = useState<UserOption[]>([])
  const [userId, setUserId] = useState('')
  const [role, setRole] = useState(initialRole || '')
  const [callTime, setCallTime] = useState('')
  const [wrapTime, setWrapTime] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/projects/assignable-staff', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : fetch('/api/users', { credentials: 'include' }).then(r2 => r2.json())))
      .then(d => {
        const list = Array.isArray(d) ? d : (d?.data || d?.users || [])
        setUsers(list.filter((u: UserOption) => u.is_active !== false))
      })
      .catch(() => {})
  }, [])

  // Build available roles with remaining slot counts when quote-constrained
  const roleOptions = useMemo(() => {
    const opByName = new Map(operationalRoles.map(r => [r.name.trim().toLowerCase(), r]))

    if (Array.isArray(agreedTeam)) {
      return sortTeamRoles(
        agreedTeam
          .filter(item => !/\bassistant\b/i.test(item.role))
          .map(item => {
            const assigned = existingAssignments.filter(
              a => a.role.trim().toLowerCase() === item.role.trim().toLowerCase()
            ).length
            const remaining = Math.max(0, item.quantity - assigned)
            const opMeta = opByName.get(item.role.trim().toLowerCase())
            return {
              value: item.role,
              operationalRoleId: item.operationalRoleId ?? opMeta?.id ?? null,
              operationalRoleCategory: item.operationalRoleCategory ?? opMeta?.category ?? null,
              label: `${item.role} (${remaining} of ${item.quantity} left)`,
              disabled: remaining === 0,
              remaining,
            }
          }),
        o => o.value
      )
    }

    if (operationalRoles.length > 0) {
      return sortTeamRoles(
        operationalRoles
          .filter(r => r.active && !/\bassistant\b/i.test(r.name) && r.category.trim().toLowerCase() !== 'assistant')
          .map(r => ({
            value: r.name,
            operationalRoleId: r.id,
            operationalRoleCategory: r.category,
            label: r.name,
            disabled: false,
            remaining: 1,
          })),
        o => o.value
      )
    }

    return VALID_ROLES.map(r => ({
      value: r,
      operationalRoleId: null,
      operationalRoleCategory: null as string | null,
      label: r.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
      disabled: false,
      remaining: 1,
    }))
  }, [agreedTeam, existingAssignments, operationalRoles])

  // Auto-select the first open role if none selected
  useEffect(() => {
    if (!role) {
      const firstOpen = roleOptions.find(o => !o.disabled)
      if (firstOpen) setRole(firstOpen.value)
    }
  }, [role, roleOptions])

  const selectedRoleMeta = useMemo(
    () => roleOptions.find(o => o.value === role) || null,
    [roleOptions, role]
  )

  const isAdminUser = (u: UserOption) =>
    u.role === 'admin' || (Array.isArray(u.roles) && u.roles.includes('admin'))

  // Strictly filter staff by operational role category, while always including Admins
  const filteredUsers = useMemo(() => {
    if (!selectedRoleMeta) return users
    const targetOpId = selectedRoleMeta.operationalRoleId
    const targetName = selectedRoleMeta.value.trim().toLowerCase()
    const targetCategory = selectedRoleMeta.operationalRoleCategory?.trim().toLowerCase() || (
      targetName.includes('photographer') ? 'photographer'
        : (targetName.includes('videographer') || targetName.includes('cinematographer')) ? 'videographer'
          : null
    )

    const inCategory = users.filter(u => {
      if (isAdminUser(u)) return true
      if (targetOpId != null && Number(u.operational_role_id) === Number(targetOpId)) return true
      const userCat = u.operational_role_category?.trim().toLowerCase()
      if (targetCategory && userCat) return userCat === targetCategory
      const userRoleText = (u.operational_role_name || u.crew_type || '').trim().toLowerCase()
      if (!userRoleText) return false
      if (targetCategory === 'photographer') return userRoleText.includes('photographer')
      if (targetCategory === 'videographer') return userRoleText.includes('videographer') || userRoleText.includes('cinematographer')
      return userRoleText === targetName
    })

    // Sort exact role match first, then same category, then Admins
    const sorted = [...inCategory].sort((a, b) => {
      const aExact = (targetOpId != null && Number(a.operational_role_id) === Number(targetOpId)) ||
        (a.operational_role_name?.trim().toLowerCase() === targetName)
      const bExact = (targetOpId != null && Number(b.operational_role_id) === Number(targetOpId)) ||
        (b.operational_role_name?.trim().toLowerCase() === targetName)
      if (aExact !== bExact) return aExact ? -1 : 1
      const aAdminOnly = isAdminUser(a) && !a.operational_role_name
      const bAdminOnly = isAdminUser(b) && !b.operational_role_name
      if (aAdminOnly !== bAdminOnly) return aAdminOnly ? 1 : -1
      return (a.nickname || a.name).localeCompare(b.nickname || b.name)
    })

    return sorted
  }, [users, selectedRoleMeta])

  const handleSubmit = async () => {
    if (!userId || !role) { setError('Select a user and role'); return }
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`/api/projects/events/${eventId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          user_id: Number(userId),
          role,
          call_time: callTime || null,
          wrap_time: wrapTime || null,
          notes: notes || null,
        }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload?.error || 'Failed to assign team member')
      onSuccess()
      onClose()
    } catch (err: any) {
      setError(err?.message || 'Failed to assign team member')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="text-base font-semibold text-[var(--foreground)]">Assign Crew Member</h3>
            {eventLabel && <p className="text-xs text-neutral-500 mt-0.5">{eventLabel}</p>}
          </div>
          <button onClick={onClose} aria-label="Close modal" className="text-neutral-500 hover:text-[var(--foreground)] transition p-1">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1 block">Operational Role</label>
            {initialRole ? (
              <div className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm font-medium text-[var(--foreground)]">
                {initialRole}
              </div>
            ) : (
              <select
                value={role}
                onChange={e => setRole(e.target.value)}
                className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)]"
              >
                <option value="">Select...</option>
                {roleOptions.map(o => (
                  <option key={o.value} value={o.value} disabled={o.disabled}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1 block">Team Member</label>
            <select
              value={userId}
              onChange={e => setUserId(e.target.value)}
              className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)]"
            >
              <option value="">
                {filteredUsers.length === 0 ? 'No matching staff configured for this role' : 'Select...'}
              </option>
              {filteredUsers.map(u => (
                <option key={u.id} value={u.id}>
                  {u.nickname || u.name}
                  {u.operational_role_name
                    ? ` (${u.operational_role_name})`
                    : isAdminUser(u)
                      ? ' (Admin)'
                      : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1 block">Call Time</label>
              <input value={callTime} onChange={e => setCallTime(e.target.value)} placeholder="e.g. 8:00 AM" className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)]" />
            </div>
            <div>
              <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1 block">Wrap Time</label>
              <input value={wrapTime} onChange={e => setWrapTime(e.target.value)} placeholder="e.g. 6:00 PM" className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)]" />
            </div>
          </div>
          <div>
            <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1 block">Notes</label>
            <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes..." className="w-full bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)]" />
          </div>
        </div>

        {error && <p className="text-xs text-rose-400 mt-3">{error}</p>}

        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-neutral-500 hover:text-[var(--foreground)] transition">Cancel</button>
          <button onClick={handleSubmit} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition">
            {saving ? 'Assigning...' : 'Assign'}
          </button>
        </div>
      </div>
    </div>
  )
}

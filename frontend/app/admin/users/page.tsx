'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  UserX,
  X,
} from 'lucide-react'

const apiFetch = (input: RequestInfo, init: RequestInit = {}) =>
  fetch(input, { credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...init })

type Role = {
  id: number
  key: string
  label: string
}

type OperationalRole = {
  id: number
  category: string
  name: string
  active: boolean
}

type AdminUser = {
  id: number
  name?: string | null
  email?: string | null
  phone?: string | null
  nickname?: string | null
  job_title?: string | null
  crew_type?: string | null
  operational_role_id?: number | null
  is_active?: boolean | null
  is_login_enabled?: boolean | null
  force_password_reset?: boolean | null
  created_at?: string | null
  roles?: string[]
}

function getInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || '?').trim()
  const parts = source.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}

function getAvatarTone(key: string): string {
  const tones = [
    'bg-stone-200/80 text-stone-800 border-stone-300/70',
    'bg-amber-100/80 text-amber-900 border-amber-200/80',
    'bg-emerald-100/70 text-emerald-900 border-emerald-200/80',
    'bg-sky-100/70 text-sky-900 border-sky-200/80',
    'bg-rose-100/70 text-rose-900 border-rose-200/80',
  ]
  let hash = 0
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0
  }
  return tones[Math.abs(hash) % tones.length]
}

function roleBadgeClass(roleKey: string): string {
  if (roleKey === 'admin') {
    return 'bg-neutral-900 text-white border-neutral-900'
  }
  if (roleKey === 'crew') {
    return 'bg-[var(--surface-strong)] text-[var(--foreground)] border-[var(--border-strong)]'
  }
  return 'bg-[var(--surface-muted)] text-neutral-700 border-[var(--border)]'
}

export default function AdminUsersPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [roles, setRoles] = useState<Role[]>([])
  const [operationalRoles, setOperationalRoles] = useState<OperationalRole[]>([])

  const [searchQuery, setSearchQuery] = useState('')
  const [showDisabled, setShowDisabled] = useState(false)
  const [roleFilter, setRoleFilter] = useState<string>('all')

  const roleMap = useMemo(() => new Map(roles.map(r => [r.key, r.label])), [roles])
  const opRoleMap = useMemo(() => new Map(operationalRoles.map(r => [r.id, r])), [operationalRoles])

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [rolesRes, opsRes, usersRes] = await Promise.all([
        apiFetch('/api/admin/roles'),
        apiFetch('/api/operational-roles'),
        apiFetch('/api/admin/users'),
      ])
      const [rolesData, opsData, usersData] = await Promise.all([
        rolesRes.json().catch(() => []),
        opsRes.json().catch(() => []),
        usersRes.json().catch(() => []),
      ])
      if (!usersRes.ok) {
        setError(usersData?.error || 'Unable to load users directory.')
        setLoading(false)
        return
      }
      setRoles(Array.isArray(rolesData) ? rolesData : [])
      setOperationalRoles(Array.isArray(opsData) ? opsData : [])
      setUsers(Array.isArray(usersData) ? usersData : [])
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load users directory.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const statusCounts = useMemo(() => {
    let active = 0
    let archived = 0
    for (const user of users) {
      if (user.is_active === false) archived += 1
      else active += 1
    }
    return { active, archived }
  }, [users])

  const hasActiveFilters = Boolean(searchQuery.trim()) || roleFilter !== 'all'

  const resetFilters = () => {
    setSearchQuery('')
    setRoleFilter('all')
  }

  const visibleUsers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return users.filter(user => {
      const isArchived = user.is_active === false
      if (showDisabled !== isArchived) return false

      const userRoles = Array.isArray(user.roles) ? user.roles : []
      if (roleFilter !== 'all' && !userRoles.includes(roleFilter)) return false

      if (!query) return true
      const opRole = user.operational_role_id ? opRoleMap.get(user.operational_role_id) : undefined
      const haystack = [
        user.name,
        user.nickname,
        user.email,
        user.phone,
        user.job_title,
        user.crew_type,
        opRole?.name,
        opRole?.category,
        ...userRoles.map(r => roleMap.get(r) || r),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()

      return haystack.includes(query)
    })
  }, [users, showDisabled, roleFilter, searchQuery, opRoleMap, roleMap])

  const currentTabTotal = showDisabled ? statusCounts.archived : statusCounts.active

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)] md:text-[28px]">
            Users
          </h1>
          <p className="text-sm text-neutral-600">
            Manage team accounts, roles, crew specializations, and login access.
          </p>
        </div>

        <Link
          href="/admin/users/new"
          className="btn-pill inline-flex min-h-10 items-center gap-2 rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add New User
        </Link>
      </header>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-full border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-800 transition hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      <section
        aria-label="Directory filters"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 lg:max-w-sm">
            <label htmlFor="users-search" className="sr-only">
              Search users by name, email, phone, or role
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400"
              aria-hidden="true"
            />
            <input
              id="users-search"
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search name, phone, email, or role…"
              autoComplete="off"
              className="min-h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] py-2 pl-9 pr-9 text-sm text-[var(--foreground)] placeholder:text-neutral-500 transition focus:border-[var(--border-strong)] focus:bg-[var(--surface)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-neutral-500 transition hover:bg-[var(--surface-strong)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-neutral-900"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <label htmlFor="users-role-filter" className="sr-only">
                Filter by role
              </label>
              <select
                id="users-role-filter"
                value={roleFilter}
                onChange={e => setRoleFilter(e.target.value)}
                className="min-h-9 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--foreground)] transition hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900"
              >
                <option value="all">All roles</option>
                {roles.map(role => (
                  <option key={role.key} value={role.key}>
                    {role.label}
                  </option>
                ))}
              </select>
            </div>

            <div
              role="group"
              aria-label="Account status"
              className="inline-flex rounded-full border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-xs font-medium"
            >
              <button
                type="button"
                aria-pressed={!showDisabled}
                onClick={() => setShowDisabled(false)}
                className={`min-h-8 rounded-full px-3 py-1 tabular-nums transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900 ${
                  !showDisabled
                    ? 'bg-neutral-900 text-white'
                    : 'text-neutral-600 hover:text-[var(--foreground)]'
                }`}
              >
                Active ({statusCounts.active})
              </button>
              <button
                type="button"
                aria-pressed={showDisabled}
                onClick={() => setShowDisabled(true)}
                className={`min-h-8 rounded-full px-3 py-1 tabular-nums transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900 ${
                  showDisabled
                    ? 'bg-neutral-900 text-white'
                    : 'text-neutral-600 hover:text-[var(--foreground)]'
                }`}
              >
                Archived ({statusCounts.archived})
              </button>
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs text-neutral-600">
          <p aria-live="polite" className="tabular-nums">
            {loading
              ? 'Loading directory…'
              : `Showing ${visibleUsers.length} of ${currentTabTotal} ${showDisabled ? 'archived' : 'active'} ${currentTabTotal === 1 ? 'user' : 'users'}`}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="font-medium text-[var(--foreground)] underline decoration-[var(--border-strong)] underline-offset-4 transition hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
            >
              Reset filters
            </button>
          )}
        </div>
      </section>

      <section
        aria-busy={loading}
        className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
      >
        {loading ? (
          <div className="divide-y divide-[var(--border)] p-4 sm:p-5" aria-label="Loading users">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1 animate-pulse"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-9 w-9 shrink-0 rounded-full bg-[var(--surface-strong)]" />
                  <div className="space-y-1.5">
                    <div className="h-3.5 w-36 rounded bg-[var(--surface-strong)]" />
                    <div className="h-3 w-24 rounded bg-[var(--surface-muted)]" />
                  </div>
                </div>
                <div className="hidden sm:block h-3.5 w-44 rounded bg-[var(--surface-muted)]" />
                <div className="h-6 w-20 rounded-full bg-[var(--surface-muted)]" />
              </div>
            ))}
          </div>
        ) : visibleUsers.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-muted)] text-neutral-500">
              <UserX className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-3 text-base font-semibold text-[var(--foreground)]">
              {hasActiveFilters
                ? 'No matching users'
                : showDisabled
                  ? 'No archived users'
                  : 'No users yet'}
            </h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-neutral-600">
              {hasActiveFilters
                ? 'Try clearing your search or switching role and status filters.'
                : showDisabled
                  ? 'Disabled accounts will appear here when archived from a user profile.'
                  : 'Add your first team member or crew user to grant studio access.'}
            </p>
            <div className="mt-5 flex justify-center gap-3">
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--foreground)] transition hover:bg-[var(--surface-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
                >
                  Clear filters
                </button>
              ) : (
                !showDisabled && (
                  <Link
                    href="/admin/users/new"
                    className="btn-pill inline-flex items-center gap-2 rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Add New User
                  </Link>
                )
              )}
            </div>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="users-directory-caption"
            className="users-table-region overflow-x-auto focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-neutral-900"
          >
            <table className="users-table w-full border-separate border-spacing-0 text-left text-sm">
              <caption id="users-directory-caption" className="sr-only">
                Users directory
              </caption>
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)] text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-600">
                  <th scope="col" className="w-[30%] border-b border-[var(--border)] px-5 py-3">
                    Member
                  </th>
                  <th scope="col" className="w-[24%] border-b border-[var(--border)] px-4 py-3">
                    Contact
                  </th>
                  <th scope="col" className="w-[22%] border-b border-[var(--border)] px-4 py-3">
                    Roles &amp; Specialization
                  </th>
                  <th scope="col" className="w-[15%] border-b border-[var(--border)] px-4 py-3">
                    Access
                  </th>
                  <th scope="col" className="w-[9%] border-b border-[var(--border)] px-5 py-3 text-right">
                    <span className="sr-only">Open user</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map(user => {
                  const userRoles = Array.isArray(user.roles) ? user.roles : []
                  const isCrew = userRoles.includes('crew')
                  const opRole = user.operational_role_id ? opRoleMap.get(user.operational_role_id) : undefined
                  const specialization = opRole
                    ? `${opRole.category} · ${opRole.name}`
                    : user.crew_type || null
                  const displayName = user.name?.trim() || user.email?.trim() || user.phone || `User #${user.id}`
                  const secondaryLine = [user.nickname?.trim(), user.job_title?.trim()].filter(Boolean).join(' · ')
                  const loginEnabled = user.is_login_enabled !== false
                  const isArchived = user.is_active === false

                  return (
                    <tr
                      key={user.id}
                      onClick={e => {
                        if ((e.target as HTMLElement).closest('a, button')) return
                        const sel = window.getSelection()?.toString()
                        if (sel) return
                        router.push(`/admin/users/${user.id}`)
                      }}
                      className="users-row group cursor-pointer transition-colors duration-150 hover:bg-[var(--surface-muted)]"
                    >
                      <th
                        scope="row"
                        className="users-cell-head border-b border-[var(--border)] px-5 py-3.5 text-left font-normal align-middle"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            aria-hidden="true"
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tracking-wide ${getAvatarTone(displayName)}`}
                          >
                            {getInitials(user.name, user.email)}
                          </span>
                          <div className="min-w-0">
                            <Link
                              href={`/admin/users/${user.id}`}
                              className="block truncate font-semibold text-[var(--foreground)] group-hover:underline underline-offset-4 decoration-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 rounded"
                            >
                              {displayName}
                            </Link>
                            {(secondaryLine || isArchived) && (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-neutral-600">
                                {secondaryLine && <span className="truncate">{secondaryLine}</span>}
                                {isArchived && (
                                  <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-600">
                                    Archived
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </th>

                      <td
                        data-label="Contact"
                        className="users-cell border-b border-[var(--border)] px-4 py-3.5 align-middle"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="truncate text-sm text-[var(--foreground)]">
                            {user.email || <span className="text-neutral-500">No email</span>}
                          </div>
                          <div className="truncate text-xs text-neutral-600 tabular-nums">
                            {user.phone || 'No phone'}
                          </div>
                        </div>
                      </td>

                      <td
                        data-label="Roles"
                        className="users-cell border-b border-[var(--border)] px-4 py-3.5 align-middle"
                      >
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap gap-1.5">
                            {userRoles.length ? (
                              userRoles.map(roleKey => (
                                <span
                                  key={roleKey}
                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${roleBadgeClass(roleKey)}`}
                                >
                                  {roleMap.get(roleKey) || roleKey}
                                </span>
                              ))
                            ) : (
                              <span className="text-xs text-neutral-500">No roles assigned</span>
                            )}
                          </div>
                          {isCrew && (
                            <div className="text-xs text-neutral-600">
                              {specialization || (
                                <span className="text-amber-800">Operational role unset</span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      <td
                        data-label="Access"
                        className="users-cell border-b border-[var(--border)] px-4 py-3.5 align-middle"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              loginEnabled
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-[var(--border)] bg-[var(--surface-muted)] text-neutral-600'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 rounded-full ${
                                loginEnabled ? 'bg-emerald-600' : 'bg-neutral-400'
                              }`}
                            />
                            {loginEnabled ? 'Login enabled' : 'Login disabled'}
                          </span>
                          {user.force_password_reset && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                              <KeyRound className="h-3 w-3" aria-hidden="true" />
                              Reset pending
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="users-cell-action border-b border-[var(--border)] px-5 py-3.5 text-right align-middle">
                        <span
                          aria-hidden="true"
                          className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--foreground)]"
                        >
                          Manage
                          <ChevronRight className="h-4 w-4" />
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <style>{`
        .users-table-region {
          container-type: inline-size;
        }
        .users-table {
          table-layout: fixed;
        }
        .users-table tbody tr:last-child th,
        .users-table tbody tr:last-child td {
          border-bottom: 0;
        }
        @container (width < 720px) {
          .users-table,
          .users-table thead,
          .users-table tbody,
          .users-table tr,
          .users-table th,
          .users-table td {
            display: block;
          }
          .users-table thead {
            display: none;
          }
          .users-table tbody {
            padding: 0.5rem;
          }
          .users-table .users-row {
            margin-block-end: 0.75rem;
            border: 1px solid var(--border);
            border-radius: 0.875rem;
            background: var(--surface);
            overflow: hidden;
          }
          .users-table .users-row:last-child {
            margin-block-end: 0;
          }
          .users-table .users-cell-head {
            border-bottom: 1px solid var(--border);
            background: var(--surface-muted);
            padding: 0.875rem 1rem;
          }
          .users-table .users-cell {
            display: grid;
            grid-template-columns: 6.5rem minmax(0, 1fr);
            gap: 0.5rem;
            align-items: start;
            padding: 0.65rem 1rem;
            border-bottom: 1px solid var(--border);
          }
          .users-table .users-cell::before {
            content: attr(data-label);
            font-size: 0.7rem;
            font-weight: 600;
            letter-spacing: 0.08em;
            text-transform: uppercase;
            color: var(--color-neutral-500, #737373);
            padding-top: 0.15rem;
          }
          .users-table .users-cell-action {
            display: none;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .users-table * {
            transition-duration: 0.01ms !important;
          }
        }
      `}</style>
    </div>
  )
}

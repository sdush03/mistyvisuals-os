'use client'

import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { Calendar, Check, ExternalLink, HelpCircle, PhoneCall, Users } from 'lucide-react'
import type { ProjectPreCall } from './types'

interface Props {
  projectId: string
  preCalls: ProjectPreCall[]
  canEdit: boolean
  onUpdated: () => void
  onJumpToEvents?: (eventId?: string) => void
}

type DraftState = {
  scheduled_at: string
  notes: string
}

function fmtDate(d: string | null) {
  if (!d) return 'TBD'
  try {
    const dt = new Date(d.includes('T') ? d : `${d}T00:00:00`)
    if (isNaN(dt.getTime())) return d
    return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  } catch {
    return d
  }
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return ''
  try {
    const dt = new Date(iso)
    if (isNaN(dt.getTime())) return ''
    const y = dt.getFullYear()
    const m = String(dt.getMonth() + 1).padStart(2, '0')
    const day = String(dt.getDate()).padStart(2, '0')
    const hh = String(dt.getHours()).padStart(2, '0')
    const mm = String(dt.getMinutes()).padStart(2, '0')
    return `${y}-${m}-${day}T${hh}:${mm}`
  } catch {
    return ''
  }
}

function buildDraftFromPreCall(pc: ProjectPreCall): DraftState {
  return {
    scheduled_at: toDatetimeLocalValue(pc.scheduled_at),
    notes: pc.notes || '',
  }
}

const URGENCY_BADGES: Record<ProjectPreCall['urgency'], { label: string; cls: string }> = {
  completed: {
    label: 'Done',
    cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  },
  overdue: {
    label: 'Overdue',
    cls: 'bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/30',
  },
  due_soon: {
    label: 'Due Soon',
    cls: 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/30',
  },
  upcoming: {
    label: 'Upcoming',
    cls: 'bg-blue-500/12 text-blue-700 dark:text-blue-400 border-blue-500/30',
  },
  pending_dates: {
    label: 'Pending Dates',
    cls: 'bg-neutral-500/12 text-neutral-600 border-neutral-500/25',
  },
}

export default function PreCallsSection({
  projectId,
  preCalls,
  canEdit,
  onUpdated,
  onJumpToEvents,
}: Props) {
  const [savingId, setSavingId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({})
  const dirtyIdsRef = useRef<Set<string>>(new Set())
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({})
  const [errorMsg, setErrorMsg] = useState('')
  const [statusMsg, setStatusMsg] = useState('')

  // Help tooltip state: hover/focus on desktop, long-press on mobile
  const [showHelp, setShowHelp] = useState(false)
  const helpRef = useRef<HTMLDivElement | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isTouchRef = useRef(false)
  const longPressedRef = useRef(false)

  useEffect(() => {
    setDrafts(prev => {
      const next: Record<string, DraftState> = {}
      for (const pc of preCalls) {
        if (dirtyIdsRef.current.has(pc.id) && prev[pc.id]) {
          next[pc.id] = prev[pc.id]
        } else {
          next[pc.id] = buildDraftFromPreCall(pc)
        }
      }
      return next
    })
  }, [preCalls])

  useEffect(() => {
    if (!showHelp) return
    const onPointerDown = (e: PointerEvent) => {
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) {
        setShowHelp(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowHelp(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [showHelp])

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    }
  }, [])

  const updateDraft = (id: string, patch: Partial<DraftState>, base: DraftState) => {
    dirtyIdsRef.current.add(id)
    setDrafts(prev => ({
      ...prev,
      [id]: { ...(prev[id] || base), ...patch },
    }))
  }

  const patchPreCall = async (
    preCallId: string,
    payload: Record<string, unknown>,
    clearDirty = false,
    announcement = 'Pre-call updated.'
  ) => {
    setSavingId(preCallId)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const res = await fetch(`/api/projects/pre-calls/${preCallId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Failed to update pre-call')
      if (clearDirty) dirtyIdsRef.current.delete(preCallId)
      setStatusMsg(announcement)
      onUpdated()
    } catch (e: unknown) {
      setErrorMsg(e instanceof Error ? e.message : 'Failed to update pre-call')
    } finally {
      setSavingId(null)
    }
  }

  const buildPendingFieldChanges = (pc: ProjectPreCall, draft: DraftState) => {
    const payload: Record<string, unknown> = {}
    if (draft.scheduled_at !== toDatetimeLocalValue(pc.scheduled_at)) {
      payload.scheduled_at = draft.scheduled_at ? new Date(draft.scheduled_at).toISOString() : null
    }
    if ((draft.notes || '') !== (pc.notes || '')) {
      payload.notes = draft.notes || null
    }
    return payload
  }

  const completedCount = preCalls.filter(pc => pc.is_precall_done).length

  return (
    <section
      id="project-pre-calls"
      aria-labelledby="pre-calls-heading"
      className="bg-[var(--surface)] rounded-2xl border border-[var(--border)]"
    >
      <div className="px-5 py-4 flex items-center justify-between gap-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 relative" ref={helpRef}>
          <h2 id="pre-calls-heading" className="text-sm font-semibold text-[var(--foreground)] flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-neutral-600 shrink-0" aria-hidden="true" />
            <span>Pre-Calls</span>
            <span className="text-xs font-normal text-neutral-600 tabular-nums">
              ({completedCount}/{preCalls.length})
            </span>
          </h2>

          <button
            type="button"
            aria-label="Pre-call scheduling rule"
            aria-expanded={showHelp}
            aria-describedby={showHelp ? 'precall-help-popover' : undefined}
            style={{ WebkitTouchCallout: 'none', userSelect: 'none' }}
            onMouseEnter={() => {
              if (!isTouchRef.current) setShowHelp(true)
            }}
            onMouseLeave={() => {
              if (!isTouchRef.current) setShowHelp(false)
            }}
            onFocus={() => setShowHelp(true)}
            onBlur={() => {
              if (!isTouchRef.current) setShowHelp(false)
            }}
            onTouchStart={() => {
              isTouchRef.current = true
              longPressedRef.current = false
              if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
              longPressTimerRef.current = setTimeout(() => {
                longPressedRef.current = true
                setShowHelp(true)
                if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
                  try { navigator.vibrate(15) } catch {}
                }
              }, 400)
            }}
            onTouchMove={() => {
              if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
            }}
            onTouchEnd={() => {
              if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
            }}
            onTouchCancel={() => {
              if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
            }}
            onClick={(e) => {
              e.preventDefault()
              if (longPressedRef.current) {
                longPressedRef.current = false
                return
              }
              setShowHelp(prev => !prev)
            }}
            className="inline-flex items-center justify-center w-6 h-6 rounded-full text-neutral-500 hover:text-[var(--foreground)] hover:bg-[var(--surface-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)] transition"
          >
            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          {showHelp && (
            <div
              id="precall-help-popover"
              role="tooltip"
              className="absolute left-0 top-full mt-2 z-50 w-72 sm:w-80 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-3 text-xs text-[var(--foreground)] shadow-lg leading-relaxed"
            >
              Events within 30 days share one pre-call due 15 days before the first event. Events more than 30 days apart get separate pre-calls.
            </div>
          )}
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="mx-5 mt-4 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs font-medium text-rose-700 dark:text-rose-400">
          {errorMsg}
        </div>
      )}

      {statusMsg && !errorMsg && (
        <p role="status" aria-live="polite" className="sr-only">
          {statusMsg}
        </p>
      )}

      {preCalls.length === 0 ? (
        <div className="p-5 text-center text-xs text-neutral-600">
          No active events yet.
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {preCalls.map(pc => {
            const baseDraft = buildDraftFromPreCall(pc)
            const draft = drafts[pc.id] || baseDraft
            const urgencyMeta = URGENCY_BADGES[pc.urgency] || URGENCY_BADGES.upcoming
            const isSaving = savingId === pc.id
            const crewInfo = pc.checklist.crew_ready
            const firstUnassignedEventId = crewInfo.unassigned_events?.[0]?.id
            const assignHref = firstUnassignedEventId
              ? `/projects/${projectId}#event-${firstUnassignedEventId}`
              : `/projects/${projectId}#project-events`
            const pendingChanges = buildPendingFieldChanges(pc, draft)
            const hasUnsavedDraft = Object.keys(pendingChanges).length > 0

            const dtInputId = `pc-dt-${pc.id}`
            const notesInputId = `pc-notes-${pc.id}`
            const doneCheckId = `pc-done-${pc.id}`

            const checklistRows: {
              key: 'onboarding' | 'questionnaire' | 'crew_ready'
              overrideField: 'checklist_onboarding_override' | 'checklist_questionnaire_override' | 'checklist_crew_override'
              title: string
              isCompleted: boolean
              override: boolean | null
              statusText: string
            }[] = [
              {
                key: 'onboarding',
                overrideField: 'checklist_onboarding_override',
                title: pc.checklist.onboarding.label,
                isCompleted: pc.checklist.onboarding.is_completed,
                override: pc.checklist.onboarding.override,
                statusText: pc.checklist.onboarding.auto_completed
                  ? 'Done'
                  : `Pending (${!pc.checklist.onboarding.bride_done && !pc.checklist.onboarding.groom_done ? 'Bride & Groom' : !pc.checklist.onboarding.bride_done ? 'Bride' : 'Groom'})`,
              },
              {
                key: 'questionnaire',
                overrideField: 'checklist_questionnaire_override',
                title: pc.checklist.questionnaire.label,
                isCompleted: pc.checklist.questionnaire.is_completed,
                override: pc.checklist.questionnaire.override,
                statusText:
                  pc.checklist.questionnaire.questionnaire_status === 'completed'
                    ? 'Submitted'
                    : pc.checklist.questionnaire.questionnaire_status === 'in_progress'
                      ? 'In progress'
                      : 'Not started',
              },
              {
                key: 'crew_ready',
                overrideField: 'checklist_crew_override',
                title: pc.checklist.crew_ready.label,
                isCompleted: crewInfo.is_completed,
                override: crewInfo.override,
                statusText:
                  crewInfo.required_slots > 0
                    ? `${crewInfo.filled_slots}/${crewInfo.required_slots} staffed`
                    : `${pc.events_count} ${pc.events_count === 1 ? 'event' : 'events'}`,
              },
            ]

            return (
              <div key={pc.id} className="p-5 space-y-3.5">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {preCalls.length > 1 && (
                        <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-[var(--surface-strong)] text-[var(--foreground)] border border-[var(--border)]">
                          Pre-Call {pc.cluster_index}
                        </span>
                      )}
                      <h3 className="text-sm font-semibold text-[var(--foreground)]">
                        {pc.cluster_label}
                      </h3>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${urgencyMeta.cls}`}>
                        {urgencyMeta.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-600 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Due <strong className="text-[var(--foreground)]">{fmtDate(pc.due_date)}</strong>
                      </span>
                      <span>·</span>
                      <span>{pc.events_count} {pc.events_count === 1 ? 'event' : 'events'}</span>
                      <span>·</span>
                      <span className="font-medium text-[var(--foreground)]">
                        {pc.checklist_summary.completed}/{pc.checklist_summary.total}
                      </span>
                    </div>
                  </div>

                  {/* Schedule + Complete */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <label htmlFor={dtInputId} className="sr-only">
                      Scheduled call date and time
                    </label>
                    <input
                      id={dtInputId}
                      name={dtInputId}
                      type="datetime-local"
                      disabled={!canEdit || isSaving}
                      value={draft.scheduled_at}
                      onChange={e => updateDraft(pc.id, { scheduled_at: e.target.value }, baseDraft)}
                      onBlur={() => {
                        const currentVal = toDatetimeLocalValue(pc.scheduled_at)
                        if (draft.scheduled_at !== currentVal) {
                          patchPreCall(
                            pc.id,
                            { scheduled_at: draft.scheduled_at ? new Date(draft.scheduled_at).toISOString() : null },
                            true,
                            'Call time saved.'
                          )
                        }
                      }}
                      className="min-h-[36px] bg-[var(--surface-muted)] border border-[var(--border-strong)] rounded-lg px-2.5 py-1 text-xs text-[var(--foreground)] tabular-nums disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)]"
                    />

                    {canEdit && hasUnsavedDraft && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => patchPreCall(pc.id, pendingChanges, true, 'Pre-call saved.')}
                        className="inline-flex items-center min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--surface-strong)] text-[var(--foreground)] border border-[var(--border-strong)] hover:bg-[var(--surface-muted)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)] transition"
                      >
                        {isSaving ? 'Saving…' : 'Save'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={!canEdit || isSaving}
                      onClick={() =>
                        patchPreCall(
                          pc.id,
                          { ...pendingChanges, is_precall_done: !pc.is_precall_done },
                          true,
                          !pc.is_precall_done ? 'Marked pre-call done.' : 'Reopened pre-call.'
                        )
                      }
                      className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)] ${
                        pc.is_precall_done
                          ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                          : 'bg-[var(--surface)] text-[var(--foreground)] border-[var(--border-strong)] hover:bg-[var(--surface-strong)]'
                      } disabled:opacity-50`}
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      {pc.is_precall_done ? 'Completed' : 'Mark Done'}
                    </button>
                  </div>
                </div>

                {/* 4-Item Checklist */}
                <div className="bg-[var(--surface-muted)]/60 rounded-xl border border-[var(--border)] divide-y divide-[var(--border)]">
                  {checklistRows.map(item => {
                    const chkId = `pc-chk-${pc.id}-${item.key}`
                    return (
                      <div key={item.key} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            id={chkId}
                            name={chkId}
                            type="checkbox"
                            checked={item.isCompleted}
                            disabled={!canEdit || isSaving}
                            onChange={() =>
                              patchPreCall(pc.id, { [item.overrideField]: !item.isCompleted })
                            }
                            className="w-4 h-4 rounded border-[var(--border-strong)] accent-emerald-600 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)]"
                          />
                          <label
                            htmlFor={chkId}
                            className={`font-medium cursor-pointer ${item.isCompleted ? 'line-through text-neutral-600' : 'text-[var(--foreground)]'}`}
                          >
                            {item.title}
                          </label>
                        </div>

                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span className="text-xs text-neutral-600 tabular-nums">{item.statusText}</span>

                          {item.key === 'crew_ready' && crewInfo.unassigned_event_count > 0 && (
                            onJumpToEvents ? (
                              <button
                                type="button"
                                onClick={() => onJumpToEvents(firstUnassignedEventId)}
                                className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 transition"
                              >
                                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                                Assign Crew ({crewInfo.unassigned_event_count})
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                              </button>
                            ) : (
                              <Link
                                href={assignHref}
                                className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 transition"
                              >
                                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                                Assign Crew ({crewInfo.unassigned_event_count})
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                              </Link>
                            )
                          )}

                          {canEdit && item.override !== null && item.override !== undefined && (
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => patchPreCall(pc.id, { [item.overrideField]: null })}
                              className="text-xs text-neutral-600 hover:text-[var(--foreground)] underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)]"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}

                  {/* Final call & discussion */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        id={doneCheckId}
                        name={doneCheckId}
                        type="checkbox"
                        checked={pc.is_precall_done}
                        disabled={!canEdit || isSaving}
                        onChange={() =>
                          patchPreCall(pc.id, { ...pendingChanges, is_precall_done: !pc.is_precall_done }, true)
                        }
                        className="w-4 h-4 rounded border-[var(--border-strong)] accent-emerald-600 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)]"
                      />
                      <label
                        htmlFor={doneCheckId}
                        className={`font-medium cursor-pointer ${pc.is_precall_done ? 'line-through text-neutral-600' : 'text-[var(--foreground)]'}`}
                      >
                        {pc.checklist.pre_call_done.label}
                      </label>
                    </div>
                    <div className="text-xs text-neutral-600 tabular-nums">
                      {pc.is_precall_done && pc.completed_at
                        ? `Done ${fmtDate(pc.completed_at)}`
                        : 'Pending'}
                    </div>
                  </div>
                </div>

                {/* Final Discussion Notes */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    {expandedNotes[pc.id] || Boolean(draft.notes) ? (
                      <label htmlFor={notesInputId} className="text-xs font-semibold text-neutral-600">
                        Final Call Discussion Notes
                      </label>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setExpandedNotes(prev => ({ ...prev, [pc.id]: true }))}
                        className="text-xs font-semibold text-neutral-600 hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)] transition"
                      >
                        + Add Final Call Discussion Notes
                      </button>
                    )}

                    {canEdit && (expandedNotes[pc.id] || Boolean(draft.notes)) && (draft.notes || '') !== (pc.notes || '') && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => patchPreCall(pc.id, { notes: draft.notes || null }, true, 'Discussion notes saved.')}
                        className="px-3 py-1 rounded-md bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)]"
                      >
                        {isSaving ? 'Saving…' : 'Save Notes'}
                      </button>
                    )}
                  </div>
                  {(expandedNotes[pc.id] || Boolean(draft.notes)) && (
                    <textarea
                      id={notesInputId}
                      name={notesInputId}
                      rows={2}
                      disabled={!canEdit || isSaving}
                      value={draft.notes}
                      placeholder="Entry timings, VIP family notes, rituals, drone permissions, outfit/decor palette..."
                      onChange={e => updateDraft(pc.id, { notes: e.target.value }, baseDraft)}
                      onBlur={() => {
                        if (canEdit && (draft.notes || '') !== (pc.notes || '')) {
                          patchPreCall(pc.id, { notes: draft.notes || null }, true, 'Discussion notes saved.')
                        }
                      }}
                      className="w-full bg-[var(--surface-muted)] border border-[var(--border-strong)] rounded-lg px-3 py-2 text-xs text-[var(--foreground)] placeholder:text-neutral-500 focus:outline-none focus:border-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--foreground)] disabled:opacity-60"
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

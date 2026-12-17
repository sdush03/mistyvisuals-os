export interface Project {
  id: string
  lead_id: number
  quote_group_id: number | null
  quote_version_id: number | null
  proposal_snapshot_id: number | null
  invoice_id: number | null
  name: string
  status: 'upcoming' | 'ongoing' | 'completed' | 'archived'
  start_date: string | null
  end_date: string | null
  city: string | null
  is_destination: boolean
  project_manager_id: number | null
  project_manager_name: string | null
  project_manager_nickname: string | null
  creative_director_id?: number | null
  creative_director_name?: string | null
  creative_director_nickname?: string | null
  assigned_user_id?: number | null
  assigned_user_name?: string | null
  can_edit?: boolean
  canEdit?: boolean
  lead_name: string | null
  lead_phone: string | null
  notes: string | null
  created_at: string
  slug: string | null
  passcode: string | null
  bride_name: string | null
  groom_name: string | null
  bride_phone_primary: string | null
  bride_phone_secondary?: string | null
  groom_phone_primary: string | null
  groom_phone_secondary?: string | null
  bride_email: string | null
  groom_email: string | null
  bride_instagram: string | null
  groom_instagram: string | null
  onboarding_profiles?: OnboardingProfilesAdminData | null
}

export interface OnboardingProfileAdmin {
  id: string
  role: 'bride' | 'groom'
  name: string | null
  phone_primary: string | null
  phone_secondary: string | null
  email: string | null
  instagram: string | null
  selfie_url: string | null
  is_completed: boolean
  completed_at: string | null
  updated_at: string | null
}

export interface OnboardingProfilesAdminData {
  bride: OnboardingProfileAdmin | null
  groom: OnboardingProfileAdmin | null
  isFullyCompleted: boolean
}

export interface AgreedTeamRole {
  role: string
  operationalRoleId?: number | null
  operationalRoleCategory?: string | null
  quantity: number
}

export interface OperationalRoleOption {
  id: number
  category: string
  name: string
  active: boolean
}

export interface ProjectEvent {
  id: string
  project_id: string
  lead_event_id: number | null
  event_type: string | null
  event_date: string | null
  pax: number | null
  venue: string | null
  venue_address: string | null
  start_time: string | null
  end_time: string | null
  slot: string | null
  notes: string | null
  created_at: string
  is_verified: boolean
  agreed_team?: AgreedTeamRole[] | null
}

export interface TeamAssignment {
  id: string
  project_event_id: string
  user_id: number
  role: string
  call_time: string | null
  wrap_time: string | null
  notes: string | null
  user_name: string
  user_nickname: string | null
  created_at: string
}

export interface Deliverable {
  id: string
  project_id: string
  title: string
  type: string | null
  quantity: number
  due_date: string | null
  status: 'pending' | 'in_progress' | 'client_preview' | 'revision' | 'delivered'
  notes: string | null
  created_at: string
}

export interface ChecklistItem {
  id: string
  project_id: string
  title: string
  phase: 'pre_shoot' | 'shoot_day' | 'post_shoot'
  is_completed: boolean
  created_at: string
}

export interface LineItem {
  id: number
  invoice_id: number
  description: string
  amount: string
  quantity: number
}

export interface SignedPricing {
  display_price: number
  total_cost_of_production: number
  discounted_price: number
  final_price: number
  discount_amount: number
  discount_label: string | null
  has_discount: boolean
  tier_name?: string
}

export interface Invoice {
  id: number
  lead_id: number
  project_id: string
  quote_group_id: number | null
  total_amount: string | number | null
  advance_amount: string | number | null
  balance_amount: string | number | null
  advance_paid: boolean
  status: string
  metadata: Record<string, unknown> | null
  created_at: string
  line_items: LineItem[] | null
  is_verified: boolean
  share_token: string | null
  payment_schedule: any[] | null
  signed_pricing?: SignedPricing | null
}

export interface ProjectListItem {
  id: string
  name: string
  status: 'upcoming' | 'ongoing' | 'completed' | 'archived'
  start_date: string | null
  end_date: string | null
  city: string | null
  is_destination: boolean
  lead_id: number
  created_at: string
  project_manager_name: string | null
  project_manager_nickname: string | null
  creative_director_id?: number | null
  creative_director_name?: string | null
  creative_director_nickname?: string | null
  assigned_user_id?: number | null
  assigned_user_name?: string | null
  can_edit?: boolean
  canEdit?: boolean
  slug: string | null
  events?: { id?: string; event_type?: string | null; event_date?: string | null; slot?: string | null }[]
  amount?: number | string | null
  open_pre_calls_count?: number
  next_pre_call_due?: string | null
  unassigned_events_count?: number
}

export interface PreCallUnassignedEvent {
  id: string
  event_type: string
  event_date: string | null
  filled: number
  required: number
}

export interface ProjectPreCall {
  id: string
  project_id: string
  cluster_index: number
  cluster_label: string
  cluster_start_date: string | null
  cluster_end_date: string | null
  due_date: string | null
  assigned_to: number | null
  assigned_to_name: string | null
  assigned_to_nickname: string | null
  scheduled_at: string | null
  status: 'needs_scheduling' | 'scheduled' | 'completed'
  notes: string | null
  is_precall_done: boolean
  completed_at: string | null
  completed_by: number | null
  completed_by_name: string | null
  completed_by_nickname: string | null
  urgency: 'completed' | 'pending_dates' | 'overdue' | 'due_soon' | 'upcoming'
  event_ids: string[]
  events_count: number
  assign_crew_url: string
  checklist_summary: {
    completed: number
    total: number
  }
  checklist: {
    onboarding: {
      label: string
      auto_completed: boolean
      override: boolean | null
      is_completed: boolean
      bride_done: boolean
      groom_done: boolean
    }
    questionnaire: {
      label: string
      auto_completed: boolean
      override: boolean | null
      is_completed: boolean
      questionnaire_status: string
      completed_at: string | null
    }
    crew_ready: {
      label: string
      auto_completed: boolean
      override: boolean | null
      is_completed: boolean
      filled_slots: number
      required_slots: number
      unassigned_event_count: number
      unassigned_events: PreCallUnassignedEvent[]
      assign_crew_url: string
    }
    pre_call_done: {
      label: string
      is_completed: boolean
      completed_at: string | null
      completed_by_name: string | null
    }
  }
}

export interface ProjectDetailData {
  project: Project
  events: ProjectEvent[]
  team_assignments: TeamAssignment[]
  operational_roles?: OperationalRoleOption[]
  deliverables: Deliverable[]
  checklist: ChecklistItem[]
  pre_calls?: ProjectPreCall[]
  invoice: Invoice | null
}

export interface UserOption {
  id: number
  name: string
  nickname: string | null
  role?: string | null
  roles?: string[]
  operational_role_id?: number | null
  operational_role_name?: string | null
  operational_role_category?: string | null
  crew_type?: string | null
  is_active?: boolean
}

export const STATUS_COLORS: Record<string, string> = {
  upcoming: 'bg-blue-500/15 text-blue-400 border-blue-500/20',
  ongoing: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20',
  completed: 'bg-neutral-500/15 text-neutral-400 border-neutral-500/20',
  archived: 'bg-neutral-500/10 text-neutral-500 border-neutral-500/15',
}

export const INVOICE_STATUS_COLORS: Record<string, string> = {
  draft: 'bg-neutral-500/15 text-neutral-400 border-neutral-500/20',
  partial: 'bg-amber-500/15 text-amber-400 border-amber-500/20',
  paid: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20',
  overdue: 'bg-rose-500/15 text-rose-400 border-rose-500/20',
}

export const DELIVERABLE_STATUS_COLORS: Record<string, string> = {
  pending: 'bg-neutral-500/15 text-neutral-400',
  in_progress: 'bg-blue-500/15 text-blue-400',
  client_preview: 'bg-violet-500/15 text-violet-400',
  revision: 'bg-amber-500/15 text-amber-400',
  delivered: 'bg-emerald-500/15 text-emerald-400',
}

export const PHASE_LABELS: Record<string, string> = {
  pre_shoot: 'Pre-Shoot',
  shoot_day: 'Shoot Day',
  post_shoot: 'Post-Shoot',
}

export const VALID_ROLES = ['photographer', 'cinematographer', 'drone', 'editor', 'album_designer'] as const

export const DELIVERABLE_STATUSES = ['pending', 'in_progress', 'client_preview', 'revision', 'delivered'] as const

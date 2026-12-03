CREATE TABLE IF NOT EXISTS project_pre_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cluster_index INTEGER NOT NULL,
  cluster_label TEXT NOT NULL,
  cluster_start_date DATE,
  cluster_end_date DATE,
  due_date DATE,
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  scheduled_at TIMESTAMPTZ(6),
  status VARCHAR(30) NOT NULL DEFAULT 'needs_scheduling',
  notes TEXT,
  checklist_onboarding_override BOOLEAN,
  checklist_questionnaire_override BOOLEAN,
  checklist_crew_override BOOLEAN,
  is_precall_done BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ(6),
  completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ(6) DEFAULT NOW(),
  updated_at TIMESTAMPTZ(6) DEFAULT NOW(),
  CONSTRAINT uq_project_pre_calls_project_cluster UNIQUE (project_id, cluster_index)
);

CREATE INDEX IF NOT EXISTS idx_project_pre_calls_project_id ON project_pre_calls(project_id);
CREATE INDEX IF NOT EXISTS idx_project_pre_calls_due_date ON project_pre_calls(due_date);
CREATE INDEX IF NOT EXISTS idx_project_pre_calls_assigned_to ON project_pre_calls(assigned_to);

CREATE TABLE IF NOT EXISTS project_pre_call_events (
  pre_call_id UUID NOT NULL REFERENCES project_pre_calls(id) ON DELETE CASCADE,
  project_event_id UUID NOT NULL REFERENCES project_events(id) ON DELETE CASCADE,
  PRIMARY KEY (pre_call_id, project_event_id)
);

CREATE INDEX IF NOT EXISTS idx_project_pre_call_events_event_id ON project_pre_call_events(project_event_id);

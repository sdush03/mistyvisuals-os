ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS creative_director_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_projects_creative_director_id ON projects(creative_director_id);

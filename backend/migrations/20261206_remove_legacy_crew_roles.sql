-- Remove legacy photographer/cinematographer roles from user roles (replaced by crew + operational_roles)

INSERT INTO roles (key, label)
VALUES ('crew', 'Crew')
ON CONFLICT (key) DO NOTHING;

-- Migrate any users still holding legacy roles to crew before removing those roles
INSERT INTO user_roles (user_id, role_id)
SELECT DISTINCT ur.user_id, crew_role.id
FROM user_roles ur
JOIN roles legacy_role ON legacy_role.id = ur.role_id
JOIN roles crew_role ON crew_role.key = 'crew'
WHERE legacy_role.key IN ('photographer', 'cinematographer')
ON CONFLICT (user_id, role_id) DO NOTHING;

DELETE FROM user_roles
WHERE role_id IN (SELECT id FROM roles WHERE key IN ('photographer', 'cinematographer'));

DELETE FROM roles
WHERE key IN ('photographer', 'cinematographer');

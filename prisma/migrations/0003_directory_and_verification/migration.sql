-- One open review round per business at each stage.
CREATE UNIQUE INDEX verification_one_open ON verification_cases (business_id, status) WHERE status IN ('DRAFT','PENDING');

-- Single source for "which policy applies now": the branch's own, else its category's, else the parent category's.
CREATE FUNCTION effective_policy_id(p_branch uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT p.id
  FROM branches br
  JOIN businesses b ON b.id = br.business_id
  JOIN categories c ON c.id = b.category_id
  JOIN policy_versions p ON p.branch_id = br.id
    OR (p.branch_id IS NULL AND (p.category_id = c.id OR p.category_id = c.parent_id))
  WHERE br.id = p_branch AND p.effective_at <= now()
  ORDER BY (p.branch_id IS NOT NULL) DESC, (p.category_id = c.id) DESC, p.version DESC
  LIMIT 1
$$;

-- Single source for "is this branch open at this instant", in the branch's own time zone.
-- opening_rules: {"mon": [["09:00","13:00"],["15:00","21:00"]], ...}. Windows never cross midnight; "24:00" is allowed.
CREATE FUNCTION branch_open_at(p_branch uuid, p_at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT br.availability <> 'TEMPORARILY_CLOSED'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(br.opening_rules -> to_char(p_at AT TIME ZONE br.timezone, 'dy'), '[]'::jsonb)) w
      WHERE to_char(p_at AT TIME ZONE br.timezone, 'HH24:MI') >= w ->> 0
        AND to_char(p_at AT TIME ZONE br.timezone, 'HH24:MI') < w ->> 1)
    AND NOT EXISTS (
      SELECT 1 FROM availability_exceptions x
      WHERE x.branch_id = br.id AND x.resource_id IS NULL AND x.start_at <= p_at AND x.end_at > p_at)
  FROM branches br WHERE br.id = p_branch
$$;

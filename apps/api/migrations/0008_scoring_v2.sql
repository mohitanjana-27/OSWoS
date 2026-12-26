-- Scoring version 2 reads more of each PR, records which rules produced a score,
-- and keeps profiles with too little evidence off the Wall.
ALTER TABLE pull_requests
  ADD COLUMN is_draft boolean,
  ADD COLUMN author_login text,
  ADD COLUMN merged_by_login text,
  ADD COLUMN author_association text,
  ADD COLUMN repository_stars integer CHECK (repository_stars >= 0),
  ADD COLUMN closing_issue_count integer CHECK (closing_issue_count >= 0),
  ADD COLUMN files jsonb CHECK (files IS NULL OR jsonb_typeof(files) = 'array');

-- Rows that already exist were scored by version 1. Every insert after this one sets both columns.
ALTER TABLE scan_scores
  ADD COLUMN scoring_version integer NOT NULL DEFAULT 1 CHECK (scoring_version >= 1),
  ADD COLUMN ranked boolean NOT NULL DEFAULT true;

-- Version 1 ranked every profile. Unrank those with fewer than 3 merged or closed PRs until
-- `npm run db:rescore` recomputes them.
UPDATE scan_scores
SET ranked = false
WHERE pr_count = 0
  OR COALESCE((metrics->>'mergedCount')::integer, 0) + COALESCE((metrics->>'closedCount')::integer, 0) < 3;

ALTER TABLE pull_requests ADD COLUMN repository_description text;

CREATE TABLE pr_judgments (
  user_id text NOT NULL,
  github_id text NOT NULL,
  question_set integer NOT NULL CHECK (question_set >= 1),
  model text NOT NULL,
  state_hash text NOT NULL,
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  input_tokens integer NOT NULL CHECK (input_tokens >= 0),
  judged_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, github_id),
  FOREIGN KEY (user_id, github_id) REFERENCES pull_requests (user_id, github_id) ON DELETE CASCADE
);

CREATE INDEX pr_judgments_judged_at_idx ON pr_judgments (judged_at);


ALTER TABLE scan_scores ADD COLUMN judge_version text;

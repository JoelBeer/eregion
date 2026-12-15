/**
 * Schema migrations, applied in order. `PRAGMA user_version` records how many have run.
 * Never edit a released migration; add a new one.
 */
export const migrations: string[] = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    initials TEXT NOT NULL,
    color TEXT NOT NULL,
    variables TEXT NOT NULL DEFAULT '[]',
    live_slots INTEGER NOT NULL DEFAULT 2 CHECK (live_slots > 0),
    linear TEXT NOT NULL DEFAULT '{}',
    github TEXT NOT NULL DEFAULT '{}',
    setup_step INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE repos (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    runtime TEXT NOT NULL,
    default_branch TEXT NOT NULL DEFAULT 'main',
    github_repo TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (project_id, name)
  );

  CREATE TABLE steps (
    id INTEGER PRIMARY KEY,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    phase TEXT NOT NULL CHECK (phase IN ('setup', 'teardown')),
    position INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('command', 'set_env', 'copy_file', 'script')),
    config TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE services (
    id INTEGER PRIMARY KEY,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    ready_check TEXT NOT NULL DEFAULT '{}',
    open_url TEXT
  );

  CREATE TABLE pipelines (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    stages TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (project_id, version)
  );

  CREATE TABLE crew (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    adapter TEXT NOT NULL CHECK (adapter IN ('claude-code', 'cursor')),
    model TEXT NOT NULL,
    seed INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    linear_id TEXT,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT,
    description TEXT NOT NULL DEFAULT '',
    linear_data TEXT NOT NULL DEFAULT '{}',
    pipeline_version INTEGER,
    stage TEXT NOT NULL DEFAULT 'backlog',
    status TEXT NOT NULL DEFAULT 'idle'
      CHECK (status IN ('idle', 'running', 'needs_you', 'stopped', 'done')),
    stop_reason TEXT
      CHECK (stop_reason IS NULL OR stop_reason IN ('blocked', 'stuck', 'setup_failed', 'loop_limit', 'ci_needs_you')),
    stop_detail TEXT,
    loop INTEGER NOT NULL DEFAULT 1,
    slot INTEGER,
    branch TEXT,
    affected_repos TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (project_id, key)
  );

  CREATE TABLE chats (
    id INTEGER PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    crew_id INTEGER REFERENCES crew(id) ON DELETE SET NULL,
    model TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'New chat',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE runs (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    crew_id INTEGER REFERENCES crew(id) ON DELETE SET NULL,
    adapter TEXT NOT NULL,
    model TEXT NOT NULL,
    loop INTEGER NOT NULL DEFAULT 1,
    session_id TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    result TEXT NOT NULL DEFAULT 'running' CHECK (result IN ('running', 'done', 'failed', 'stopped')),
    tokens_in INTEGER,
    tokens_out INTEGER,
    tokens_cached INTEGER,
    cost_usd REAL,
    CHECK (ticket_id IS NOT NULL OR chat_id IS NOT NULL)
  );

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    dictated INTEGER NOT NULL DEFAULT 0,
    delivery TEXT NOT NULL CHECK (delivery IN ('now', 'queue')),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'delivered')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    delivered_at TEXT
  );

  CREATE TABLE pull_requests (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    url TEXT NOT NULL,
    draft INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed')),
    autofix INTEGER NOT NULL DEFAULT 1,
    autofix_paused_reason TEXT,
    head_sha TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (ticket_id, repo_id)
  );

  CREATE TABLE ci_attempts (
    id INTEGER PRIMARY KEY,
    pull_request_id INTEGER NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
    check_name TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'fixed', 'needs-you')),
    run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX repos_project ON repos(project_id);
  CREATE INDEX steps_repo ON steps(repo_id, phase, position);
  CREATE INDEX tickets_project ON tickets(project_id, stage);
  CREATE INDEX runs_ticket ON runs(ticket_id);
  CREATE INDEX runs_chat ON runs(chat_id);
  CREATE INDEX events_run ON events(run_id, id);
  CREATE INDEX messages_run ON messages(run_id, status);
  CREATE INDEX ci_attempts_pr ON ci_attempts(pull_request_id, check_name);
  `,
  `
  ALTER TABLE projects ADD COLUMN setup_parallel INTEGER NOT NULL DEFAULT 0;
  `,
  `
  CREATE TABLE ticket_log (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    kind TEXT NOT NULL,
    message TEXT NOT NULL
  );
  CREATE INDEX ticket_log_ticket ON ticket_log(ticket_id, id);
  `,
  `
  ALTER TABLE tickets ADD COLUMN review_failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tickets ADD COLUMN extra_loops INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tickets ADD COLUMN current_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
  ALTER TABLE tickets ADD COLUMN plan_approved_at TEXT;
  ALTER TABLE tickets ADD COLUMN waiting_for TEXT;
  `,
  `
  ALTER TABLE pull_requests ADD COLUMN title TEXT NOT NULL DEFAULT '';
  ALTER TABLE pull_requests ADD COLUMN base TEXT NOT NULL DEFAULT '';
  ALTER TABLE pull_requests ADD COLUMN branch TEXT NOT NULL DEFAULT '';
  ALTER TABLE pull_requests ADD COLUMN additions INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pull_requests ADD COLUMN deletions INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pull_requests ADD COLUMN changed_files INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pull_requests ADD COLUMN checks TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE pull_requests ADD COLUMN rerun_sha TEXT;
  ALTER TABLE pull_requests ADD COLUMN pushed_sha TEXT;
  ALTER TABLE ci_attempts ADD COLUMN head_sha TEXT;
  `,
  `
  ALTER TABLE pull_requests ADD COLUMN checks_scope TEXT;
  ALTER TABLE pull_requests ADD COLUMN checked_at TEXT;
  ALTER TABLE pull_requests ADD COLUMN merged_at TEXT;
  `,
  `
  ALTER TABLE chats ADD COLUMN adapter TEXT NOT NULL DEFAULT 'claude-code';
  ALTER TABLE chats ADD COLUMN repo_ids TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE chats ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'));
  `,
  `
  ALTER TABLE crew ADD COLUMN parts TEXT NOT NULL DEFAULT '{}';
  `,
  // Generic stages: loop counts per stage instead of one review count (review_failures and extra_loops
  // are no longer read). A ticket that failed review keeps its count under the default Review stage.
  `
  ALTER TABLE tickets ADD COLUMN loops TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE tickets ADD COLUMN returned_from TEXT;
  UPDATE tickets SET loops = json_object('review', json_object('failures', review_failures, 'extra', extra_loops))
    WHERE review_failures > 0 OR extra_loops > 0;
  UPDATE tickets SET returned_from = 'review' WHERE review_failures > 0 AND status <> 'done';
  `,
  // Agent connectors: a crew member can use any agent (Codex, or one you add), so crew.adapter loses its
  // CHECK. SQLite can't drop a CHECK, so the table is rebuilt; migrate() turns foreign keys off around this.
  `
  CREATE TABLE crew_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    adapter TEXT NOT NULL,
    model TEXT NOT NULL,
    seed INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    parts TEXT NOT NULL DEFAULT '{}'
  );
  INSERT INTO crew_new (id, name, role, adapter, model, seed, created_at, parts)
    SELECT id, name, role, adapter, model, seed, created_at, parts FROM crew;
  DROP TABLE crew;
  ALTER TABLE crew_new RENAME TO crew;
  `,
  // Ticket sources: where a project's tickets come from (Linear, GitHub Issues, Jira, GitLab, or nowhere).
  `
  ALTER TABLE projects ADD COLUMN source TEXT NOT NULL DEFAULT '{}';
  `,
  // Checks Watch CI ignores for a ticket (a coverage gate you've decided not to fix, say).
  `
  ALTER TABLE tickets ADD COLUMN ignored_checks TEXT NOT NULL DEFAULT '[]';
  `,
  // Where a run's cost came from: null for what the agent reported itself (or nothing), 'cursor' once
  // Cursor's Admin API has said what it charged for a Cursor run.
  `
  ALTER TABLE runs ADD COLUMN cost_source TEXT;
  `,
  // When a reset to Plan took the run off its ticket. It's kept, so Costs still counts what it spent.
  `
  ALTER TABLE runs ADD COLUMN reset_at TEXT;
  `,
  // The ticket a Forge chat asks about, when it was sent from the ticket.
  `
  ALTER TABLE chats ADD COLUMN ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL;
  `,
  // How a repo wants its commit messages: 'detect' follows its commitlint config. Types override the config's.
  `
  ALTER TABLE repos ADD COLUMN commit_style TEXT NOT NULL DEFAULT 'detect';
  ALTER TABLE repos ADD COLUMN commit_types TEXT NOT NULL DEFAULT '[]';
  `,
  // Files you've marked viewed in a diff, with the blob you saw: a later commit that changes the file shows it
  // as changed since you viewed it. The subject is what the diff is of (`ticket:<id>`).
  `
  CREATE TABLE diff_views (
    subject TEXT NOT NULL,
    repo TEXT NOT NULL,
    path TEXT NOT NULL,
    blob TEXT NOT NULL,
    viewed_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (subject, repo, path)
  );
  `,
  // PRs and branches you review in Eregion, each in its own detached worktree; and when you last opened a
  // diff's comments (`ticket:<id>` or `review:<id>`), so later ones show as new.
  `
  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('pr', 'branch')),
    pr_number INTEGER,
    pr_url TEXT,
    title TEXT NOT NULL DEFAULT '',
    author TEXT,
    base_ref TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    remote_head_sha TEXT,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed', 'removed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX reviews_project ON reviews(project_id, state);
  CREATE TABLE diff_seen (
    subject TEXT PRIMARY KEY,
    seen_at TEXT NOT NULL
  );
  `,
  // Whether each PR merges cleanly, as GitHub last said; the PR comments sent back to Build and what came of each;
  // and what you've cleared from Home that GitHub doesn't track (a dismissed approval, a resolved PR comment).
  `
  ALTER TABLE pull_requests ADD COLUMN mergeable TEXT NOT NULL DEFAULT 'unknown';
  ALTER TABLE pull_requests ADD COLUMN mergeable_checked_at TEXT;
  CREATE TABLE pr_feedback (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('thread', 'comment')),
    github_id TEXT NOT NULL,
    label TEXT NOT NULL,
    loop INTEGER NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_head_sha TEXT,
    outcome TEXT CHECK (outcome IN ('addressed', 'explained')),
    note TEXT,
    addressed_sha TEXT,
    reply_url TEXT
  );
  CREATE INDEX pr_feedback_ticket ON pr_feedback(ticket_id);
  CREATE TABLE inbox_marks (
    key TEXT PRIMARY KEY,
    marked_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // How a finished ticket ended when it wasn't by merging: 'no-change' is closed in Plan with nothing to build.
  `
  ALTER TABLE tickets ADD COLUMN outcome TEXT;
  `,
  // Agent reviews of a review's PR: the run, the commit it read, its findings (JSON, with what became of each on
  // GitHub) and how it went. Their runs belong to the review, so Costs can count them: runs gains review_id, and
  // its CHECK (a ticket or a chat) takes a review too. SQLite can't change a CHECK, so the table is rebuilt;
  // migrate() turns foreign keys off around this.
  `
  CREATE TABLE runs_new (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
    review_id INTEGER REFERENCES reviews(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    crew_id INTEGER REFERENCES crew(id) ON DELETE SET NULL,
    adapter TEXT NOT NULL,
    model TEXT NOT NULL,
    loop INTEGER NOT NULL DEFAULT 1,
    session_id TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    result TEXT NOT NULL DEFAULT 'running' CHECK (result IN ('running', 'done', 'failed', 'stopped')),
    tokens_in INTEGER,
    tokens_out INTEGER,
    tokens_cached INTEGER,
    cost_usd REAL,
    cost_source TEXT,
    reset_at TEXT,
    CHECK (ticket_id IS NOT NULL OR chat_id IS NOT NULL OR review_id IS NOT NULL)
  );
  INSERT INTO runs_new (id, ticket_id, chat_id, stage, crew_id, adapter, model, loop, session_id, started_at, ended_at, result, tokens_in, tokens_out, tokens_cached, cost_usd, cost_source, reset_at)
    SELECT id, ticket_id, chat_id, stage, crew_id, adapter, model, loop, session_id, started_at, ended_at, result, tokens_in, tokens_out, tokens_cached, cost_usd, cost_source, reset_at FROM runs;
  DROP TABLE runs;
  ALTER TABLE runs_new RENAME TO runs;
  CREATE INDEX runs_ticket ON runs(ticket_id);
  CREATE INDEX runs_chat ON runs(chat_id);
  CREATE INDEX runs_review ON runs(review_id);
  CREATE TABLE agent_reviews (
    id INTEGER PRIMARY KEY,
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    crew_id INTEGER,
    head_sha TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'posting', 'done', 'failed', 'stopped')),
    summary TEXT,
    findings TEXT NOT NULL DEFAULT '[]',
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX agent_reviews_review ON agent_reviews(review_id);
  `,
  // Tag families (plan 6): each family's colour, kept for the whole project once given. `chosen` marks one you
  // picked rather than one Eregion handed out. A repo's release family is the one "since" lines use; null
  // means the family with the most tags.
  `
  CREATE TABLE tag_families (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    family TEXT NOT NULL,
    colour TEXT NOT NULL,
    chosen INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, family)
  );
  ALTER TABLE repos ADD COLUMN release_family TEXT;
  `,
  // Interactive review (plan 8): a walkthrough of a ticket's change (the stage, or a CI fix waiting to be pushed) or
  // of a colleague's PR, and the changes agreed during it. `from_shas` and `to_shas` are the range walked through,
  // per repo; `final_shas` is where each ticket branch ended up at Finish, which the next walkthrough starts from.
  // The walkthrough's text stays in its outputs folder, as findings.json does.
  `
  CREATE TABLE walkthroughs (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
    review_id INTEGER REFERENCES reviews(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('stage', 'ci-fix', 'pr')),
    stage_id TEXT,
    guide_crew_id INTEGER,
    guide_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    chunk_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    writing TEXT NOT NULL DEFAULT '[]',
    from_shas TEXT NOT NULL DEFAULT '{}',
    to_shas TEXT NOT NULL DEFAULT '{}',
    final_shas TEXT,
    state TEXT NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing', 'ready', 'finishing', 'finished', 'failed')),
    stop_id TEXT,
    seen TEXT NOT NULL DEFAULT '[]',
    ci TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT,
    CHECK (ticket_id IS NOT NULL OR review_id IS NOT NULL)
  );
  CREATE INDEX walkthroughs_ticket ON walkthroughs(ticket_id);
  CREATE INDEX walkthroughs_review ON walkthroughs(review_id);
  CREATE TABLE walkthrough_changes (
    id INTEGER PRIMARY KEY,
    walkthrough_id INTEGER NOT NULL REFERENCES walkthroughs(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    stop_id TEXT NOT NULL DEFAULT '',
    request TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'checking', 'ready', 'approved', 'rejected', 'failed', 'cancelled', 'dropped', 'posted', 'deleted')),
    run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    checkpoints TEXT NOT NULL DEFAULT '{}',
    subject TEXT,
    commits TEXT NOT NULL DEFAULT '{}',
    comment TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (walkthrough_id, request_id)
  );
  `,
  // Sub-issues: the branch each repo's ticket branch starts from and merges into, by repo name, chosen when
  // the worktree is first made (a parent's feature branch). A repo not listed uses its default branch.
  `
  ALTER TABLE tickets ADD COLUMN base_branches TEXT NOT NULL DEFAULT '{}';
  `
]

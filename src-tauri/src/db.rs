//! SQLite persistence for prompt history and key/value settings.
//!
//! `Db` wraps a `parking_lot::Mutex<rusqlite::Connection>` behind an `Arc`
//! so it can be cheaply cloned and shared across threads / tasks.

use std::sync::Arc;

use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use rusqlite::{params, Connection};

use crate::answer_context::AnswerContext;
use crate::protocol::{AskRequest, AskResponse};

/// Shared database handle — cheap to clone.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    /// Open (or create) the database at `path`, running all migrations.
    pub fn open(path: &std::path::Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        migrate(&conn)?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }

    /// Record the outcome of a prompt after `registry.ask()` returns.
    ///
    /// `created_at` is the instant the ask started (before parking);
    /// `resolved_at` is now (after returning). Failures are NOT propagated —
    /// callers log them and carry on. `context` is stored only for a real
    /// answer: a timeout or a stored secret never gets one.
    pub fn record_prompt(
        &self,
        req: &AskRequest,
        prompt_id: &str,
        outcome: &AskResponse,
        created_at: DateTime<Utc>,
        context: Option<&AnswerContext>,
    ) -> rusqlite::Result<()> {
        let resolved_at = Utc::now().to_rfc3339();
        let created_at_str = created_at.to_rfc3339();

        // Serialize enum fields as their serde wire strings.
        let input_kind = serde_json::to_value(&req.input.kind)
            .ok()
            .and_then(|v| v.as_str().map(|s| s.to_string()))
            .unwrap_or_default();
        let flow: Option<String> = req
            .flow
            .as_ref()
            .and_then(|f| serde_json::to_value(f).ok())
            .and_then(|v| v.as_str().map(|s| s.to_string()));
        let urgency = serde_json::to_value(&req.urgency)
            .ok()
            .and_then(|v| v.as_str().map(|s| s.to_string()))
            .unwrap_or_default();
        // Persist the audio SOURCE, never the payload: a file path when the
        // agent pointed at a file, NULL for a data URI (nothing durable to
        // record) and for prompts without audio. Keeps the DB small and avoids
        // parking megabytes of base64 in a file the user backs up.
        let audio_path: Option<&str> = req.audio_path.as_deref();
        let source_url = req.source_session.as_ref().map(|session| session.url());

        let (status, answer, via, elapsed_s): (&str, Option<String>, Option<String>, Option<f64>) =
            match outcome {
                AskResponse::Answered { answer, via, elapsed_s, .. } => {
                    let via_str = serde_json::to_value(via)
                        .ok()
                        .and_then(|v| v.as_str().map(|s| s.to_string()));
                    ("answered", Some(answer.clone()), via_str, Some(*elapsed_s))
                }
                AskResponse::TimedOut { .. } => ("timed_out", None, None, None),
                // A captured credential is NEVER persisted. The row records that
                // a secret was stored (status answered, via secret, answer NULL)
                // so history stays honest — "you stored openai_api_key at 14:02"
                // — without keeping the value. `via = "secret"` is what tells
                // this apart from an empty ack answer.
                AskResponse::SecretStored { .. } => ("answered", None, Some("secret".into()), None),
            };

        let context: Option<String> = context
            .filter(|_| matches!(outcome, AskResponse::Answered { .. }))
            .and_then(|c| serde_json::to_string(c).ok());

        self.0.lock().execute(
            "INSERT INTO prompts \
             (prompt_id, title, body_md, input_kind, flow, urgency, \
              status, answer, via, elapsed_s, created_at, resolved_at, agent, audio_path, source_url, context) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                prompt_id,
                req.title,
                req.body_md,
                input_kind,
                flow,
                urgency,
                status,
                answer,
                via,
                elapsed_s,
                created_at_str,
                resolved_at,
                req.agent,
                audio_path,
                source_url,
                context,
            ],
        )?;
        Ok(())
    }

    /// How many answers have context saved with them.
    pub fn count_answer_context(&self) -> rusqlite::Result<i64> {
        self.0.lock().query_row(
            "SELECT COUNT(*) FROM prompts WHERE context IS NOT NULL",
            [],
            |row| row.get(0),
        )
    }

    /// Erase all saved answer context, keeping the answers themselves.
    /// VACUUM rewrites the file, because cleared values would otherwise stay
    /// readable in SQLite's free space.
    pub fn delete_answer_context(&self) -> rusqlite::Result<()> {
        self.0.lock().execute_batch(
            "UPDATE prompts SET context = NULL WHERE context IS NOT NULL; VACUUM;",
        )
    }

    /// Expose the raw connection lock for integration tests that need to query
    /// the DB directly. Not intended for production code paths.
    #[doc(hidden)]
    pub fn raw_conn(&self) -> Arc<Mutex<Connection>> {
        self.0.clone()
    }

    /// Every distinct agent name recorded in the history, alphabetically.
    /// Blank/NULL names (rows written before the `agent` column existed) are
    /// excluded. Used by the settings window's per-agent color list.
    pub fn distinct_agents(&self) -> rusqlite::Result<Vec<String>> {
        let conn = self.0.lock();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT agent FROM prompts \
             WHERE agent IS NOT NULL AND TRIM(agent) <> '' \
             ORDER BY agent COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect()
    }

    /// Read a setting value by key.
    pub fn get_setting(&self, key: &str) -> rusqlite::Result<Option<String>> {
        let conn = self.0.lock();
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        match rows.next()? {
            Some(row) => Ok(Some(row.get(0)?)),
            None => Ok(None),
        }
    }

    /// Insert or replace a setting.
    pub fn set_setting(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.0
            .lock()
            .execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                params![key, value],
            )
            .map(|_| ())
    }

    /// Export prompt rows as JSON objects, optionally filtered to rows whose
    /// `created_at` is >= `since` (inclusive boundary).  Returns rows ordered
    /// oldest-first.  Field names are stable and match the schema column names.
    pub fn export_rows(
        &self,
        since: Option<DateTime<Utc>>,
    ) -> rusqlite::Result<Vec<serde_json::Value>> {
        let conn = self.0.lock();
        let sql = "SELECT id, prompt_id, title, body_md, input_kind, flow, urgency, \
                          status, answer, via, elapsed_s, created_at, resolved_at, agent, audio_path, source_url, context \
                   FROM prompts \
                   WHERE (?1 IS NULL OR created_at >= ?1) \
                   ORDER BY created_at ASC, id ASC";
        let since_str: Option<String> = since.map(|dt| dt.to_rfc3339());
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![since_str], |row| {
            Ok(serde_json::json!({
                "id":          row.get::<_, i64>(0)?,
                "prompt_id":   row.get::<_, String>(1)?,
                "title":       row.get::<_, String>(2)?,
                "body_md":     row.get::<_, String>(3)?,
                "input_kind":  row.get::<_, Option<String>>(4)?,
                "flow":        row.get::<_, Option<String>>(5)?,
                "urgency":     row.get::<_, Option<String>>(6)?,
                "status":      row.get::<_, String>(7)?,
                "answer":      row.get::<_, Option<String>>(8)?,
                "via":         row.get::<_, Option<String>>(9)?,
                "elapsed_s":   row.get::<_, Option<f64>>(10)?,
                "created_at":  row.get::<_, String>(11)?,
                "resolved_at": row.get::<_, String>(12)?,
                "agent":       row.get::<_, Option<String>>(13)?,
                "audio_path":  row.get::<_, Option<String>>(14)?,
                "source_url":  row.get::<_, Option<String>>(15)?,
                "context":     row.get::<_, Option<String>>(16)?
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok()),
            }))
        })?;
        rows.collect()
    }
}

/// Run schema migrations.
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompts (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt_id  TEXT NOT NULL,
            title      TEXT NOT NULL,
            body_md    TEXT NOT NULL DEFAULT '',
            input_kind TEXT,
            flow       TEXT,
            urgency    TEXT,
            status     TEXT NOT NULL CHECK(status IN ('answered', 'timed_out')),
            answer     TEXT,
            via        TEXT,
            elapsed_s  REAL,
            created_at TEXT NOT NULL,
            resolved_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_prompts_created_at ON prompts(created_at);
        CREATE TABLE IF NOT EXISTS settings (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );",
    )?;
    // v0.5: who asked — the MCP client's clientInfo title/name (NULL for rows
    // written before this column existed). SQLite has no ADD COLUMN IF NOT
    // EXISTS, so probe table_info first; idempotent across launches.
    let has_agent: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('prompts') WHERE name = 'agent'")?
        .exists([])?;
    if !has_agent {
        conn.execute_batch("ALTER TABLE prompts ADD COLUMN agent TEXT;")?;
    }
    // v0.7: audio attached to a prompt — the file PATH only (never the payload),
    // NULL for data URIs and for prompts with no audio. Same idempotent probe.
    let has_audio_path: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('prompts') WHERE name = 'audio_path'")?
        .exists([])?;
    if !has_audio_path {
        conn.execute_batch("ALTER TABLE prompts ADD COLUMN audio_path TEXT;")?;
    }
    let has_source_url: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('prompts') WHERE name = 'source_url'")?
        .exists([])?;
    if !has_source_url {
        conn.execute_batch("ALTER TABLE prompts ADD COLUMN source_url TEXT;")?;
    }
    // Opt-in readings taken when the answer was given (answer_context.rs), as a
    // JSON object. NULL when the feature is off and for rows without an answer.
    let has_context: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('prompts') WHERE name = 'context'")?
        .exists([])?;
    if !has_context {
        conn.execute_batch("ALTER TABLE prompts ADD COLUMN context TEXT;")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{AskRequest, AskResponse, Flow, InputKind, InputSpec, Urgency, Via};
    use chrono::Utc;
    use tempfile::tempdir;

    /// Returns (Db, TempDir) — caller must hold TempDir alive for the test duration.
    fn open_temp_db() -> (Db, tempfile::TempDir) {
        let dir = tempdir().unwrap();
        let db = Db::open(&dir.path().join("test.db")).unwrap();
        (db, dir)
    }

    fn basic_req() -> AskRequest {
        serde_json::from_str(r#"{"title":"Deploy?","body_md":"Ship it?","timeout_s":30}"#).unwrap()
    }

    #[test]
    fn agent_is_recorded_and_exported() {
        let (db, _dir) = open_temp_db();
        let req = AskRequest { agent: Some("claude-code".into()), ..basic_req() };
        let outcome = AskResponse::TimedOut { answered: false, prompt_id: "p_a".into() };
        db.record_prompt(&req, "p_a", &outcome, Utc::now(), None).unwrap();
        let rows = db.export_rows(None).unwrap();
        assert_eq!(rows[0]["agent"], "claude-code");
    }

    #[test]
    fn migrate_adds_agent_column_to_old_db() {
        // A pre-0.5 database: prompts table without `agent`, holding a row.
        let dir = tempdir().unwrap();
        let path = dir.path().join("old.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE prompts (id INTEGER PRIMARY KEY AUTOINCREMENT,
                   prompt_id TEXT NOT NULL, title TEXT NOT NULL,
                   body_md TEXT NOT NULL DEFAULT '', input_kind TEXT, flow TEXT,
                   urgency TEXT, status TEXT NOT NULL, answer TEXT, via TEXT,
                   elapsed_s REAL, created_at TEXT NOT NULL, resolved_at TEXT NOT NULL);
                 INSERT INTO prompts (prompt_id, title, status, created_at, resolved_at)
                   VALUES ('p_old', 'old', 'timed_out', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z');",
            )
            .unwrap();
        }
        // Opening twice proves the migration is idempotent.
        drop(Db::open(&path).unwrap());
        let db = Db::open(&path).unwrap();
        let rows = db.export_rows(None).unwrap();
        assert_eq!(rows[0]["prompt_id"], "p_old");
        assert!(rows[0]["agent"].is_null());
        assert!(rows[0]["source_url"].is_null());
        assert!(rows[0]["context"].is_null());
    }

    fn answered(answer: &str) -> AskResponse {
        AskResponse::Answered { answer: answer.into(), via: Via::Text, elapsed_s: 1.0, muted: None }
    }

    #[test]
    fn answer_context_is_exported_then_deleted_without_losing_the_answer() {
        let (db, dir) = open_temp_db();
        let context = AnswerContext {
            minutes_since_break: Some(52),
            front_app: Some("com.example.Unmistakable".into()),
            on_battery: None,
        };
        db.record_prompt(&basic_req(), "p_c", &answered("3"), Utc::now(), Some(&context)).unwrap();

        let rows = db.export_rows(None).unwrap();
        assert_eq!(
            rows[0]["context"],
            serde_json::json!({"minutes_since_break": 52, "front_app": "com.example.Unmistakable"})
        );
        assert_eq!(db.count_answer_context().unwrap(), 1);

        db.delete_answer_context().unwrap();
        let rows = db.export_rows(None).unwrap();
        assert!(rows[0]["context"].is_null());
        assert_eq!(rows[0]["answer"], "3");
        assert_eq!(db.count_answer_context().unwrap(), 0);
        let file = std::fs::read(dir.path().join("test.db")).unwrap();
        assert!(
            !file.windows(12).any(|w| w == b"Unmistakable"),
            "deleted context must not survive in the file's free space"
        );
    }

    #[test]
    fn a_timeout_never_gets_context() {
        let (db, _dir) = open_temp_db();
        let context = AnswerContext { on_battery: Some(true), ..Default::default() };
        let outcome = AskResponse::TimedOut { answered: false, prompt_id: "p_t".into() };
        db.record_prompt(&basic_req(), "p_t", &outcome, Utc::now(), Some(&context)).unwrap();
        assert!(db.export_rows(None).unwrap()[0]["context"].is_null());
    }

    #[test]
    fn original_source_is_saved_in_local_history() {
        let (db, _dir) = open_temp_db();
        let id = "01234567-89ab-cdef-0123-456789abcdef";
        let req: AskRequest = serde_json::from_value(serde_json::json!({
            "title": "Original", "source_session": {"provider": "chatgpt", "id": id}
        })).unwrap();
        let outcome = AskResponse::TimedOut { answered: false, prompt_id: "p_ref".into() };
        db.record_prompt(&req, "p_ref", &outcome, Utc::now(), None).unwrap();
        assert_eq!(
            db.export_rows(None).unwrap()[0]["source_url"],
            format!("https://chatgpt.com/c/{id}"),
        );
    }

    #[test]
    fn answered_row_roundtrip() {
        let (db, _dir) = open_temp_db();
        let req = basic_req();
        let created_at = Utc::now();
        let outcome = AskResponse::Answered {
            answer: "yes".to_string(),
            via: Via::Text,
            elapsed_s: 3.5,
            muted: None,
        };
        db.record_prompt(&req, "p_0", &outcome, created_at, None).unwrap();

        let conn = db.0.lock();
        let (status, answer, via, elapsed_s): (String, Option<String>, Option<String>, Option<f64>) =
            conn.query_row(
                "SELECT status, answer, via, elapsed_s FROM prompts WHERE prompt_id = 'p_0'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();

        assert_eq!(status, "answered");
        assert_eq!(answer.as_deref(), Some("yes"));
        assert_eq!(via.as_deref(), Some("text"));
        assert!((elapsed_s.unwrap() - 3.5).abs() < 0.001);
    }

    #[test]
    fn timed_out_row_has_null_answer() {
        let (db, _dir) = open_temp_db();
        let req = basic_req();
        let created_at = Utc::now();
        let outcome = AskResponse::TimedOut { answered: false, prompt_id: "p_1".to_string() };
        db.record_prompt(&req, "p_1", &outcome, created_at, None).unwrap();

        let conn = db.0.lock();
        let (status, answer, via): (String, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT status, answer, via FROM prompts WHERE prompt_id = 'p_1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();

        assert_eq!(status, "timed_out");
        assert!(answer.is_none(), "answer must be NULL for timed_out, got {answer:?}");
        assert!(via.is_none(), "via must be NULL for timed_out");
    }

    #[test]
    fn distinct_agents_lists_recorded_names_without_duplicates_or_blanks() {
        let (db, _dir) = open_temp_db();
        let outcome = AskResponse::TimedOut { answered: false, prompt_id: "p".into() };
        for agent in [Some("claude-code"), Some("codex"), Some("claude-code"), None] {
            let req = AskRequest { agent: agent.map(str::to_string), ..basic_req() };
            db.record_prompt(&req, "p", &outcome, Utc::now(), None).unwrap();
        }
        assert_eq!(db.distinct_agents().unwrap(), vec!["claude-code", "codex"]);
    }

    #[test]
    fn settings_get_set_and_overwrite() {
        let (db, _dir) = open_temp_db();

        // get on missing key returns None
        assert_eq!(db.get_setting("foo").unwrap(), None);

        // set then get
        db.set_setting("foo", "bar").unwrap();
        assert_eq!(db.get_setting("foo").unwrap(), Some("bar".to_string()));

        // overwrite
        db.set_setting("foo", "baz").unwrap();
        assert_eq!(db.get_setting("foo").unwrap(), Some("baz".to_string()));
    }

    #[test]
    fn input_kind_and_flow_stored_as_serde_strings() {
        let (db, _dir) = open_temp_db();
        let mut req = basic_req();
        req.input = InputSpec { kind: InputKind::VoiceText, ..Default::default() };
        req.flow = Some(Flow::Mood);
        req.urgency = Urgency::High;
        let created_at = Utc::now();
        let outcome = AskResponse::Answered {
            answer: "ok".to_string(),
            via: Via::Choice,
            elapsed_s: 1.0,
            muted: None,
        };
        db.record_prompt(&req, "p_2", &outcome, created_at, None).unwrap();

        let conn = db.0.lock();
        let (input_kind, flow, urgency, via): (String, Option<String>, String, Option<String>) =
            conn.query_row(
                "SELECT input_kind, flow, urgency, via FROM prompts WHERE prompt_id = 'p_2'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();

        assert_eq!(input_kind, "voice_text");
        assert_eq!(flow.as_deref(), Some("mood"));
        assert_eq!(urgency, "high");
        assert_eq!(via.as_deref(), Some("choice"));
    }

    #[test]
    fn export_rows_empty_db_returns_empty_vec() {
        let (db, _dir) = open_temp_db();
        let rows = db.export_rows(None).unwrap();
        assert!(rows.is_empty(), "expected empty vec, got {rows:?}");
    }

    #[test]
    fn export_rows_roundtrip() {
        let (db, _dir) = open_temp_db();
        let req = basic_req();
        let created_at = Utc::now();
        let outcome = AskResponse::Answered {
            answer: "exported".to_string(),
            via: Via::Text,
            elapsed_s: 2.0,
            muted: None,
        };
        db.record_prompt(&req, "p_exp", &outcome, created_at, None).unwrap();

        let rows = db.export_rows(None).unwrap();
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["prompt_id"], "p_exp");
        assert_eq!(row["title"], "Deploy?");
        assert_eq!(row["status"], "answered");
        assert_eq!(row["answer"], "exported");
        assert_eq!(row["via"], "text");
    }

    #[test]
    fn stored_secret_row_keeps_no_value() {
        // The whole point of the secret panel: history must record that a
        // credential was stored without recording the credential. `via` is the
        // discriminator — an ordinary ack would have via="text" and an answer.
        let (db, _dir) = open_temp_db();
        let value = "sk-proj-supersecretvalue123";
        let mut req = basic_req();
        req.input = InputSpec {
            kind: InputKind::Secret,
            secret_name: Some("openai_api_key".into()),
            secret_format: Some("openai_api_key".into()),
            secret_label: None,
        };
        let outcome = AskResponse::SecretStored {
            stored: true,
            secret: crate::protocol::SecretReceipt {
                stored: true,
                name: "openai_api_key".into(),
                backend: "sops".into(),
                format: Some("openai_api_key".into()),
                hint: "sk-pro…t123".into(),
                path: "/tmp/openai_api_key.sops.json".into(),
            },
        };
        db.record_prompt(&req, "p_s", &outcome, Utc::now(), None).unwrap();

        let conn = db.0.lock();
        let (status, answer, via): (String, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT status, answer, via FROM prompts WHERE prompt_id = 'p_s'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();

        assert_eq!(status, "answered", "a stored secret is a completed prompt");
        assert!(answer.is_none(), "the value must never be persisted, got {answer:?}");
        assert_eq!(via.as_deref(), Some("secret"));

        // Belt and braces: nothing anywhere in the DB may contain the value.
        let dump: String = conn
            .query_row(
                "SELECT group_concat(coalesce(answer,'') || coalesce(body_md,'') || title, ' ') \
                 FROM prompts",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!dump.contains(value), "secret leaked into the history DB: {dump}");
        assert!(!dump.contains("supersecret"), "secret fragment leaked: {dump}");
    }

    #[test]
    fn export_rows_since_filter_inclusive() {
        let (db, _dir) = open_temp_db();
        let req = basic_req();
        let t0 = Utc::now();

        // Insert row BEFORE the since boundary.
        let before = t0 - chrono::Duration::seconds(10);
        db.record_prompt(&req, "before", &AskResponse::TimedOut { answered: false, prompt_id: "before".into() }, before, None).unwrap();

        // Insert row AT the boundary (should be included — inclusive).
        db.record_prompt(&req, "at", &AskResponse::Answered { answer: "y".into(), via: Via::Text, elapsed_s: 1.0, muted: None }, t0, None).unwrap();

        // Insert row AFTER the boundary.
        let after = t0 + chrono::Duration::seconds(1);
        db.record_prompt(&req, "after", &AskResponse::Answered { answer: "z".into(), via: Via::Text, elapsed_s: 1.0, muted: None }, after, None).unwrap();

        // since = t0: "before" excluded, "at" and "after" included.
        let rows = db.export_rows(Some(t0)).unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r["prompt_id"].as_str().unwrap()).collect();
        assert!(!ids.contains(&"before"), "before should be excluded: {ids:?}");
        assert!(ids.contains(&"at"), "at-boundary row must be included: {ids:?}");
        assert!(ids.contains(&"after"), "after row must be included: {ids:?}");
    }
}

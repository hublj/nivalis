/**
 * Durable memories for the agent.
 *
 * Two product tiers share one store:
 * - always-on entries are injected into every turn's system prompt;
 * - retrieval entries are looked up per turn by keyword.
 *
 * Storage lives in the host-owned `kv` table (namespace `memory`), the same
 * boundary project memory already uses (ADR 0234). A dedicated SQLite table
 * would buy nothing here: the whole collection is small and every mutation is
 * a read-modify-write under the single `AppState` mutex, so the kv row keeps
 * the write path atomic without a schema migration.
 */
use crate::db::{anyhow, canonical_project_path, now_ms, Database, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const MEMORY_NAMESPACE: &str = "memory";
const MEMORY_KEY: &str = "entries-v1";

pub(crate) const MAX_MEMORY_ENTRIES: usize = 500;
pub(crate) const MAX_MEMORY_CONTENT_BYTES: usize = 16 * 1024;
pub(crate) const MAX_MEMORY_TITLE_CHARS: usize = 200;
const SEARCH_DEFAULT_LIMIT: usize = 8;
const SEARCH_MAX_LIMIT: usize = 50;
/// Bigrams make a Chinese query produce many tokens; cap the work per turn.
const SEARCH_MAX_TOKENS: usize = 64;

fn is_cjk(character: char) -> bool {
    matches!(
        character,
        '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}'
    )
}

fn add_token(tokens: &mut Vec<String>, token: &str) {
    if token.is_empty() || tokens.len() >= SEARCH_MAX_TOKENS {
        return;
    }
    if tokens.iter().any(|existing| existing == token) {
        return;
    }
    tokens.push(token.to_string());
}

const SCOPES: [&str; 3] = ["global", "project", "session"];
const SOURCES: [&str; 2] = ["user", "agent"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntryRecord {
    pub id: String,
    pub title: String,
    pub content: String,
    pub scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub enabled: bool,
    pub source: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub use_count: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<i64>,
}

fn load_entries(db: &Database) -> Result<Vec<MemoryEntryRecord>> {
    let Some(value) = db.kv_get(MEMORY_NAMESPACE, MEMORY_KEY)? else {
        return Ok(Vec::new());
    };
    let Some(raw) = value.get("entries").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    let mut entries: Vec<MemoryEntryRecord> = Vec::with_capacity(raw.len());
    for item in raw {
        // A malformed row must not take the whole collection down; skip it.
        if let Ok(entry) = serde_json::from_value::<MemoryEntryRecord>(item.clone()) {
            entries.push(entry);
        }
    }
    Ok(entries)
}

fn store_entries(db: &Database, entries: &[MemoryEntryRecord]) -> Result<()> {
    db.kv_set(
        MEMORY_NAMESPACE,
        MEMORY_KEY,
        &json!({ "format": "memory-v1", "entries": entries }),
    )
}

fn normalized_path(path: Option<&str>) -> Option<String> {
    path.and_then(canonical_project_path)
}

fn clean_title(raw: &str, content: &str) -> String {
    let title: String = raw.trim().chars().take(MAX_MEMORY_TITLE_CHARS).collect();
    if !title.is_empty() {
        return title;
    }
    content
        .lines()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim().chars().take(80).collect())
        .unwrap_or_else(|| "Memory".to_string())
}

fn validate_scope(scope: &str) -> Result<&str> {
    if SCOPES.contains(&scope) {
        Ok(scope)
    } else {
        Err(anyhow!(
            "memory scope must be one of global, project, session"
        ))
    }
}

fn validate_source(source: &str) -> Result<&str> {
    if SOURCES.contains(&source) {
        Ok(source)
    } else {
        Err(anyhow!("memory source must be user or agent"))
    }
}

pub(crate) fn list_memories(
    db: &Database,
    project_path: Option<&str>,
    session_id: Option<&str>,
    include_disabled: bool,
) -> Result<Vec<MemoryEntryRecord>> {
    let path = normalized_path(project_path);
    let mut entries: Vec<MemoryEntryRecord> = load_entries(db)?
        .into_iter()
        .filter(|entry| match entry.scope.as_str() {
            "global" => true,
            "project" => path.is_some() && entry.project_path == path,
            "session" => session_id.is_some() && entry.session_id.as_deref() == session_id,
            _ => false,
        })
        .filter(|entry| include_disabled || entry.enabled)
        .collect();
    entries.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.title.cmp(&right.title))
    });
    Ok(entries)
}

pub(crate) struct MemorySaveInput<'a> {
    pub id: Option<&'a str>,
    pub title: &'a str,
    pub content: &'a str,
    pub scope: &'a str,
    pub project_path: Option<&'a str>,
    pub session_id: Option<&'a str>,
    pub enabled: Option<bool>,
    pub source: &'a str,
}

pub(crate) fn save_memory(db: &Database, input: MemorySaveInput<'_>) -> Result<MemoryEntryRecord> {
    let scope = validate_scope(input.scope)?.to_string();
    let source = validate_source(input.source)?.to_string();
    let content = input.content.trim();
    if content.is_empty() {
        return Err(anyhow!("memory content must not be empty"));
    }
    if content.len() > MAX_MEMORY_CONTENT_BYTES {
        return Err(anyhow!(
            "memory content exceeds {MAX_MEMORY_CONTENT_BYTES} bytes"
        ));
    }
    let project_path = if scope == "project" {
        Some(
            normalized_path(input.project_path)
                .ok_or_else(|| anyhow!("project memory requires a project path"))?,
        )
    } else {
        None
    };
    let session_id = if scope == "session" {
        Some(
            input
                .session_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| anyhow!("session memory requires a session id"))?
                .to_string(),
        )
    } else {
        None
    };

    let mut entries = load_entries(db)?;
    let now = now_ms();
    let existing_index = input
        .id
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .and_then(|id| entries.iter().position(|entry| entry.id == id));

    let record = if let Some(index) = existing_index {
        let existing = &mut entries[index];
        existing.title = clean_title(input.title, content);
        existing.content = content.to_string();
        existing.scope = scope;
        existing.project_path = project_path;
        existing.session_id = session_id;
        if let Some(enabled) = input.enabled {
            existing.enabled = enabled;
        }
        existing.source = source;
        existing.updated_at = now;
        existing.clone()
    } else {
        if entries.len() >= MAX_MEMORY_ENTRIES {
            return Err(anyhow!(
                "memory store is full ({MAX_MEMORY_ENTRIES} entries)"
            ));
        }
        let record = MemoryEntryRecord {
            id: input
                .id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            title: clean_title(input.title, content),
            content: content.to_string(),
            scope,
            project_path,
            session_id,
            enabled: input.enabled.unwrap_or(true),
            source,
            created_at: now,
            updated_at: now,
            use_count: 0,
            last_used_at: None,
        };
        entries.push(record.clone());
        record
    };

    store_entries(db, &entries)?;
    Ok(record)
}

pub(crate) fn delete_memory(db: &Database, id: &str) -> Result<bool> {
    let mut entries = load_entries(db)?;
    let before = entries.len();
    entries.retain(|entry| entry.id != id);
    if entries.len() == before {
        return Ok(false);
    }
    store_entries(db, &entries)?;
    Ok(true)
}

pub(crate) fn set_memory_enabled(
    db: &Database,
    id: &str,
    enabled: bool,
) -> Result<MemoryEntryRecord> {
    let mut entries = load_entries(db)?;
    let entry = entries
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| anyhow!("memory not found"))?;
    entry.enabled = enabled;
    entry.updated_at = now_ms();
    let record = entry.clone();
    store_entries(db, &entries)?;
    Ok(record)
}

fn search_tokens(query: &str) -> Vec<String> {
    let lowered = query.to_lowercase();
    let mut tokens: Vec<String> = Vec::new();
    for raw in lowered.split(|character: char| !character.is_alphanumeric()) {
        if raw.is_empty() {
            continue;
        }
        add_token(&mut tokens, raw);
        // Chinese has no word boundaries and no spaces, so a short related
        // phrase would never match a memory that states the same words in a
        // different sentence. Character bigrams bridge that gap without any
        // embedding model or external call.
        let characters: Vec<char> = raw.chars().collect();
        for window in characters.windows(2) {
            if window.iter().any(|character| is_cjk(*character)) {
                let bigram: String = window.iter().collect();
                add_token(&mut tokens, &bigram);
            }
        }
    }
    tokens
}

fn score_entry(entry: &MemoryEntryRecord, tokens: &[String]) -> i64 {
    let title = entry.title.to_lowercase();
    let content = entry.content.to_lowercase();
    let mut score = 0;
    for token in tokens {
        if title.contains(token) {
            score += 3;
        }
        if content.contains(token) {
            score += 1;
        }
    }
    score
}

/// Keyword retrieval over the enabled entries visible to this project and
/// session. Scoring is intentionally simple: the collection is small, and a
/// match in the title outweighs a match in the body.
pub(crate) fn search_memories(
    db: &Database,
    query: &str,
    project_path: Option<&str>,
    session_id: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<MemoryEntryRecord>> {
    let limit = limit
        .unwrap_or(SEARCH_DEFAULT_LIMIT)
        .clamp(1, SEARCH_MAX_LIMIT);
    let tokens = search_tokens(query);
    if tokens.is_empty() {
        return Ok(Vec::new());
    }
    // Retrieval is the second tier: an unmounted entry is not injected on every
    // turn, but it stays available when the turn actually asks about it. The
    // mount switch only controls always-on injection.
    let mut scored: Vec<(i64, MemoryEntryRecord)> =
        list_memories(db, project_path, session_id, true)?
            .into_iter()
            .filter_map(|entry| {
                let score = score_entry(&entry, &tokens);
                (score > 0).then_some((score, entry))
            })
            .collect();
    scored.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| right.1.updated_at.cmp(&left.1.updated_at))
    });
    Ok(scored
        .into_iter()
        .take(limit)
        .map(|(_, entry)| entry)
        .collect())
}

/// Mark the retrieved entries as used. Retrieval is a read path, so this is
/// best effort and never fails the caller.
pub(crate) fn note_memories_used(db: &Database, ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    let Ok(mut entries) = load_entries(db) else {
        return;
    };
    let now = now_ms();
    let mut changed = false;
    for entry in entries.iter_mut() {
        if ids.iter().any(|id| id == &entry.id) {
            entry.use_count += 1;
            entry.last_used_at = Some(now);
            changed = true;
        }
    }
    if changed {
        let _ = store_entries(db, &entries);
    }
}

/// The agent-facing memory tools. Both are host-executed because the store is
/// host-owned; Main never forwards them to a plugin.
pub(crate) fn is_memory_tool(name: &str) -> bool {
    matches!(name, "MemorySearch" | "MemorySave")
}

/// Execute one memory tool call.
///
/// Agent writes land unmounted: the user mounts them on the Memory settings
/// page before they are injected on every turn. That makes "the agent proposed
/// a memory" an explicit, revocable state instead of a silent prompt change.
pub(crate) fn execute_memory_tool(
    db: &Database,
    params: &crate::tools::ToolsExecuteParams,
) -> Result<crate::tools::ToolsExecuteResult> {
    let started = std::time::Instant::now();
    let session_id = params.session_id.as_str();
    let project_path =
        crate::sessions::session_summary(db, session_id)?.and_then(|summary| summary.project_path);
    let args = &params.args;

    let outcome: Result<Value> = match params.tool_name.as_str() {
        "MemorySearch" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|value| value as usize);
            let entries =
                search_memories(db, query, project_path.as_deref(), Some(session_id), limit)?;
            let ids: Vec<String> = entries.iter().map(|entry| entry.id.clone()).collect();
            note_memories_used(db, &ids);
            Ok(json!({ "entries": entries }))
        }
        "MemorySave" => {
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("content required"))?;
            let title = args.get("title").and_then(Value::as_str).unwrap_or("");
            let default_scope = if project_path.is_some() {
                "project"
            } else {
                "global"
            };
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or(default_scope);
            let record = save_memory(
                db,
                MemorySaveInput {
                    id: None,
                    title,
                    content,
                    scope,
                    project_path: project_path.as_deref(),
                    session_id: Some(session_id),
                    enabled: Some(false),
                    source: "agent",
                },
            )?;
            Ok(json!({
                "entry": record,
                "mounted": false,
                "hint": "Saved as unmounted. The user must mount it on the Memory settings page before it is injected on every turn.",
            }))
        }
        other => Err(anyhow!("unknown memory tool {other}")),
    };

    let (ok, content, error_code) = match outcome {
        Ok(value) => (true, value, None),
        Err(error) => (
            false,
            json!({ "error": error.to_string() }),
            Some("MEMORY_TOOL_FAILED".to_string()),
        ),
    };
    Ok(crate::tools::ToolsExecuteResult {
        tool_call_id: params.tool_call_id.clone(),
        ok,
        is_error: (!ok).then_some(true),
        content,
        duration_ms: started.elapsed().as_millis() as u64,
        denied: None,
        error_code,
        command_shell_id: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Database {
        let dir = std::env::temp_dir().join(format!("xueer-memory-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Database::open(&dir.join("test.sqlite")).unwrap()
    }

    fn save(db: &Database, title: &str, content: &str, scope: &str) -> MemoryEntryRecord {
        save_memory(
            db,
            MemorySaveInput {
                id: None,
                title,
                content,
                scope,
                project_path: Some("/tmp/project"),
                session_id: Some("session-1"),
                enabled: None,
                source: "user",
            },
        )
        .unwrap()
    }

    #[test]
    fn saves_and_lists_only_visible_scopes() {
        let db = test_db();
        save(&db, "Global rule", "Prefer pnpm.", "global");
        save(&db, "Project rule", "Use the staging database.", "project");
        save(&db, "Session note", "This session only.", "session");

        let for_project =
            list_memories(&db, Some("/tmp/project"), Some("session-1"), true).unwrap();
        assert_eq!(for_project.len(), 3);
        let for_other = list_memories(&db, Some("/tmp/other"), None, true).unwrap();
        assert_eq!(
            for_other.len(),
            1,
            "only global entries follow another project"
        );
        assert_eq!(for_other[0].title, "Global rule");
    }

    #[test]
    fn unmounted_entries_are_not_always_on() {
        let db = test_db();
        let entry = save(&db, "Global rule", "Prefer pnpm.", "global");
        set_memory_enabled(&db, &entry.id, false).unwrap();

        let mounted = list_memories(&db, None, None, false).unwrap();
        assert!(mounted.is_empty());
        let all = list_memories(&db, None, None, true).unwrap();
        assert_eq!(all.len(), 1);
    }

    #[test]
    fn search_reaches_unmounted_entries_but_always_on_does_not() {
        let db = test_db();
        let keep = save(&db, "Deploy window", "Deploys freeze on Fridays.", "global");
        let unmounted = save(
            &db,
            "Deploy window",
            "Deploys also freeze on holidays.",
            "global",
        );
        set_memory_enabled(&db, &unmounted.id, false).unwrap();

        let hits = search_memories(&db, "deploy", None, None, None).unwrap();
        assert_eq!(hits.len(), 2, "retrieval covers unmounted entries");
        assert!(hits.iter().any(|entry| entry.id == keep.id));
        assert!(hits.iter().any(|entry| entry.id == unmounted.id));

        let always_on = list_memories(&db, None, None, false).unwrap();
        assert_eq!(always_on.len(), 1, "only the mounted entry is injected");
        assert_eq!(always_on[0].id, keep.id);
        assert!(search_memories(&db, "unrelated", None, None, None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn chinese_queries_reach_related_words_without_an_embedding_model() {
        let db = test_db();
        save(&db, "发布窗口", "每周五不要部署。", "global");

        // No whitespace means no word tokens; the shared bigram is the signal.
        let hits = search_memories(&db, "周五能部署吗", None, None, None).unwrap();
        assert_eq!(hits.len(), 1);

        assert!(search_memories(&db, "今天天气怎么样", None, None, None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn delete_removes_one_entry_and_is_idempotent() {
        let db = test_db();
        let entry = save(&db, "Global rule", "Prefer pnpm.", "global");
        assert!(delete_memory(&db, &entry.id).unwrap());
        assert!(!delete_memory(&db, &entry.id).unwrap());
        assert!(list_memories(&db, None, None, true).unwrap().is_empty());
    }
}

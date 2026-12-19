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
use std::collections::HashMap;

const MEMORY_NAMESPACE: &str = "memory";
const MEMORY_KEY: &str = "entries-v1";

pub(crate) const MAX_MEMORY_ENTRIES: usize = 500;
pub(crate) const MAX_MEMORY_CONTENT_BYTES: usize = 16 * 1024;
pub(crate) const MAX_MEMORY_TITLE_CHARS: usize = 200;
const SEARCH_DEFAULT_LIMIT: usize = 8;
const SEARCH_MAX_LIMIT: usize = 50;
/// Bigrams make a Chinese query produce many tokens; cap the work per turn.
const SEARCH_MAX_TOKENS: usize = 64;
/// Keep only results close to the best hit. A single generic token must not
/// pull half the store into the prompt.
const SEARCH_RELATIVE_FLOOR: f64 = 0.45;
/// A result must carry at least this much evidence even when it is the best
/// one; guards against a lone common token scoring near zero.
const SEARCH_MIN_SCORE: f64 = 0.05;
/// A hit has to carry at least one *distinctive* term. Without this gate a
/// query only shares a store-wide word ("主人") with an entry and still ranks,
/// which is exactly how an unrelated memory lands in the prompt. IDF is read
/// from the same corpus statistics the score uses.
const SEARCH_MIN_MATCH_IDF: f64 = 1.0;
/// A term this rare identifies an entry on its own, wherever the entry has it.
const SEARCH_STRONG_IDF: f64 = 2.0;
/// Below this many entries a term's document frequency says nothing about how
/// distinctive it is, so the match gate stays open and the score floors decide.
const SEARCH_GATE_MIN_DOCUMENTS: f64 = 5.0;

/// Tokens that carry no retrieval signal. Chinese has no stopword segmenter,
/// so these are the high-frequency words and character pairs a natural
/// question produces ("什么", "可以", "我的").
const STOP_TOKENS: &[&str] = &[
    "的",
    "了",
    "是",
    "我",
    "你",
    "他",
    "她",
    "它",
    "们",
    "在",
    "有",
    "和",
    "就",
    "都",
    "也",
    "不",
    "吗",
    "呢",
    "啊",
    "吧",
    "呀",
    "这",
    "那",
    "个",
    "什么",
    "怎么",
    "怎样",
    "如何",
    "为什么",
    "可以",
    "能否",
    "是否",
    "我的",
    "你的",
    "他的",
    "我们",
    "你们",
    "他们",
    "这个",
    "那个",
    "这些",
    "那些",
    "一个",
    "一下",
    "还有",
    "以及",
    "但是",
    "因为",
    "所以",
    "如果",
    "没有",
    "今天",
    "明天",
    "昨天",
    "时候",
    "the",
    "a",
    "an",
    "is",
    "are",
    "was",
    "were",
    "be",
    "to",
    "of",
    "and",
    "or",
    "in",
    "on",
    "for",
    "with",
    "do",
    "does",
    "did",
    "what",
    "how",
    "why",
    "can",
    "could",
    "would",
    "should",
    "my",
    "your",
    "you",
    "i",
    "me",
    "we",
    "it",
    "this",
    "that",
];

fn is_stop_token(token: &str) -> bool {
    STOP_TOKENS.contains(&token)
}

fn is_cjk(character: char) -> bool {
    matches!(
        character,
        '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}'
    )
}

/// Add one weighted token. A token that already arrived with a stronger
/// source (the user's own words) keeps that weight.
fn add_token(tokens: &mut Vec<(String, f64)>, token: &str, weight: f64) {
    if token.is_empty() || tokens.len() >= SEARCH_MAX_TOKENS || is_stop_token(token) {
        return;
    }
    if let Some(existing) = tokens.iter_mut().find(|(text, _)| text == token) {
        if weight > existing.1 {
            existing.1 = weight;
        }
        return;
    }
    tokens.push((token.to_string(), weight));
}

/// Lightweight semantic bridge — maps each key to a set of related words.
/// When the query produces a token that matches a key, we also inject its
/// related words as extra tokens. This is NOT a real synonym library; it
/// only covers the high-frequency lexical gaps users hit in practice
/// (e.g. query "动物" must reach memories about "猫咪").
///
/// The table stays small and host-local so there's no external model call,
/// no runtime dependency, and no latency hit.
const SEMANTIC_BRIDGES: &[(&str, &[&str])] = &[
    // Animal cluster
    (
        "动物",
        &["动物", "猫", "狗", "宠物", "兽", "禽", "pet", "animal"],
    ),
    ("宠物", &["宠物", "动物", "猫", "狗", "pet"]),
    ("猫咪", &["猫咪", "猫", "小猫", "cat"]),
    ("小猫", &["小猫", "猫", "猫咪", "cat"]),
    ("小狗", &["小狗", "狗", "狗狗", "dog"]),
    // Single-char entry points — bigram-only queries often don't hit multi-char keys
    ("猫", &["猫", "猫咪", "小猫", "动物", "宠物", "cat"]),
    ("狗", &["狗", "小狗", "狗狗", "动物", "宠物", "dog"]),
    // Music cluster
    (
        "音乐",
        &["音乐", "歌", "歌曲", "曲", "melody", "song", "music"],
    ),
    ("听歌", &["听歌", "音乐", "歌", "song", "music"]),
    // Work / time cluster
    ("部署", &["部署", "发布", "上线", "deploy", "release"]),
    (
        "发布",
        &["发布", "部署", "上线", "deploy", "release", "publish"],
    ),
    // Preference cluster
    ("喜欢", &["喜欢", "爱", "偏好", "prefer", "like", "love"]),
    ("偏好", &["偏好", "喜欢", "preference", "prefer"]),
];

const SCOPES: [&str; 3] = ["global", "project", "session"];
const SOURCES: [&str; 2] = ["user", "agent"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntryRecord {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keywords: Option<String>,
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
    pub keywords: Option<&'a str>,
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

    let keyword_str = input
        .keywords
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(str::to_string);

    let record = if let Some(index) = existing_index {
        let existing = &mut entries[index];
        existing.title = clean_title(input.title, content);
        existing.content = content.to_string();
        existing.keywords = keyword_str;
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
            keywords: keyword_str,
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

pub(crate) struct MemoryMergeInput<'a> {
    pub ids: &'a [&'a str],
    pub keep_id: &'a str,
    pub title: &'a str,
    pub content: &'a str,
    pub keywords: Option<&'a str>,
}

#[derive(Debug)]
pub(crate) struct MemoryMergeOutcome {
    pub entry: MemoryEntryRecord,
    pub removed: Vec<String>,
}

/// Fold several entries into one, keeping the identity of the chosen entry.
///
/// A merge is an edit plus deletions, never a rebuild: deleting the old entries
/// and saving a new one would hand the merged memory a new id, drop its
/// creation time, and lose the mount switch the user set on it. Every check
/// runs before anything is written, so a rejected merge leaves the store
/// untouched instead of half-applied.
pub(crate) fn merge_memories(
    db: &Database,
    input: MemoryMergeInput<'_>,
) -> Result<MemoryMergeOutcome> {
    let content = input.content.trim();
    if content.is_empty() {
        return Err(anyhow!("memory merge needs content"));
    }
    let mut wanted: Vec<&str> = Vec::new();
    for id in input.ids {
        let id = id.trim();
        if !id.is_empty() && !wanted.contains(&id) {
            wanted.push(id);
        }
    }
    if wanted.is_empty() {
        return Err(anyhow!("memory merge needs at least one id"));
    }
    let keep_id = input.keep_id.trim();
    if !wanted.contains(&keep_id) {
        return Err(anyhow!("keep id must be one of the merged ids"));
    }

    let mut entries = load_entries(db)?;
    for id in &wanted {
        if !entries.iter().any(|entry| entry.id == *id) {
            return Err(anyhow!("memory not found: {id}"));
        }
    }

    let keep_index = entries
        .iter()
        .position(|entry| entry.id == keep_id)
        .ok_or_else(|| anyhow!("memory not found: {keep_id}"))?;
    let now = now_ms();
    {
        let kept = &mut entries[keep_index];
        kept.title = clean_title(input.title, content);
        kept.content = content.to_string();
        if let Some(keywords) = input.keywords {
            let trimmed = keywords.trim();
            kept.keywords = (!trimmed.is_empty()).then(|| trimmed.to_string());
        }
        kept.updated_at = now;
    }
    let removed: Vec<String> = entries
        .iter()
        .filter(|entry| entry.id != keep_id && wanted.contains(&entry.id.as_str()))
        .map(|entry| entry.id.clone())
        .collect();
    entries.retain(|entry| entry.id == keep_id || !wanted.contains(&entry.id.as_str()));
    let entry = entries
        .iter()
        .find(|entry| entry.id == keep_id)
        .cloned()
        .ok_or_else(|| anyhow!("memory not found: {keep_id}"))?;
    store_entries(db, &entries)?;
    Ok(MemoryMergeOutcome { entry, removed })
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

fn search_tokens(query: &str) -> Vec<(String, f64)> {
    let lowered = query.to_lowercase();
    let mut tokens: Vec<(String, f64)> = Vec::new();
    let mut word = String::new();
    let mut run: Vec<char> = Vec::new();
    for character in lowered.chars() {
        if is_cjk(character) {
            flush_word(&mut tokens, &mut word);
            run.push(character);
        } else if character.is_alphanumeric() || character == '_' {
            flush_run(&mut tokens, &mut run);
            word.push(character);
        } else {
            flush_word(&mut tokens, &mut word);
            flush_run(&mut tokens, &mut run);
        }
    }
    flush_word(&mut tokens, &mut word);
    flush_run(&mut tokens, &mut run);
    // Semantic bridge — if any original token hits a bridge key, inject all
    // related words as extra tokens. This lets query "动物" reach memories
    // written as "猫咪" without requiring the user to manually fill in
    // keywords every time. A bridged word is weaker evidence than the user's
    // own wording, so it never outranks a literal match on its own.
    let original: Vec<String> = tokens.iter().map(|(text, _)| text.clone()).collect();
    for bridge_key in &original {
        for (key, related) in SEMANTIC_BRIDGES {
            if bridge_key.contains(*key) || key.contains(bridge_key.as_str()) {
                for word in *related {
                    add_token(&mut tokens, word, 0.5);
                }
            }
        }
    }
    tokens
}

/// A run of non-CJK alphanumerics is one word: Latin text has separators, so
/// the whole run is the term.
fn flush_word(tokens: &mut Vec<(String, f64)>, word: &mut String) {
    if word.is_empty() {
        return;
    }
    add_token(tokens, word, 1.0);
    word.clear();
}

/// A run of CJK characters is indexed as overlapping bigrams, never as the
/// whole run. Chinese has no spaces, so "我有哪些偏好" as a single token can
/// only ever match a memory that repeats that sentence verbatim, while its
/// bigrams reach the same words written in a different sentence. A lone CJK
/// character stays a single term so one-character queries still match.
///
/// A run that is itself a stopword is dropped together with its fragments:
/// "为什么" would otherwise leave "为什", a fragment of the same noise.
fn flush_run(tokens: &mut Vec<(String, f64)>, run: &mut Vec<char>) {
    if run.is_empty() {
        return;
    }
    let whole: String = run.iter().collect();
    if is_stop_token(&whole) {
        run.clear();
        return;
    }
    if run.len() == 1 {
        add_token(tokens, &whole, 1.0);
    } else {
        for window in run.windows(2) {
            let bigram: String = window.iter().collect();
            add_token(tokens, &bigram, 1.0);
        }
    }
    run.clear();
}

/// Corpus-wide facts one query needs: document frequency per query token and
/// the real average field lengths. Both are recomputed per search because the
/// store is small and a stale index would be worse than the scan.
struct CorpusStats {
    documents: f64,
    avg_title_len: f64,
    avg_content_len: f64,
    avg_keyword_len: f64,
    document_frequency: HashMap<String, f64>,
}

fn corpus_stats(entries: &[MemoryEntryRecord], tokens: &[(String, f64)]) -> CorpusStats {
    let documents = entries.len().max(1) as f64;
    let mut title_total = 0.0;
    let mut content_total = 0.0;
    let mut keyword_total = 0.0;
    let mut document_frequency: HashMap<String, f64> = HashMap::new();
    for entry in entries {
        let title = entry.title.to_lowercase();
        let content = entry.content.to_lowercase();
        let keywords = entry
            .keywords
            .as_deref()
            .map(str::to_lowercase)
            .unwrap_or_default();
        title_total += title.chars().count().max(1) as f64;
        content_total += content.chars().count().max(1) as f64;
        keyword_total += keywords.chars().count().max(1) as f64;
        for (token, _) in tokens {
            if title.contains(token.as_str())
                || content.contains(token.as_str())
                || keywords.contains(token.as_str())
            {
                *document_frequency.entry(token.clone()).or_insert(0.0) += 1.0;
            }
        }
    }
    let count = entries.len().max(1) as f64;
    CorpusStats {
        documents,
        avg_title_len: (title_total / count).max(1.0),
        avg_content_len: (content_total / count).max(1.0),
        avg_keyword_len: (keyword_total / count).max(1.0),
        document_frequency,
    }
}

/// Inverse document frequency for one term, from the corpus the search already
/// counted. Shared by the score and the match gate so both read the same fact.
fn token_idf(stats: &CorpusStats, token: &str) -> f64 {
    let df = stats.document_frequency.get(token).copied().unwrap_or(0.0);
    (1.0 + (stats.documents - df + 0.5) / (df + 0.5)).ln()
}

/// The query terms an entry actually contains, in query order.
fn matched_terms(entry: &MemoryEntryRecord, tokens: &[(String, f64)]) -> Vec<String> {
    let title = entry.title.to_lowercase();
    let content = entry.content.to_lowercase();
    let keywords = entry
        .keywords
        .as_deref()
        .map(str::to_lowercase)
        .unwrap_or_default();
    tokens
        .iter()
        .filter(|(token, _)| {
            title.contains(token.as_str())
                || content.contains(token.as_str())
                || keywords.contains(token.as_str())
        })
        .map(|(token, _)| token.clone())
        .collect()
}

/// Reject a hit that rests only on store-wide words.
///
/// Every entry in this project mentions "主人", so a query that shares nothing
/// but that word still scores above zero and would land in the prompt. A hit is
/// kept only when at least one matched term is rare enough to be evidence.
///
/// Document frequency only carries signal once the corpus has enough entries to
/// compare against: with three entries every term sits in one or two of them, so
/// the IDF of a real match stays below any workable gate. Below the threshold,
/// where a term sits is not evidence: a body match is a real match. The entry
/// was written to be found by its content, and a gate that only accepted title
/// or keyword terms would hide exactly the memories whose title is a summary
/// rather than the wording the user reaches for.
///
/// Measured against 555 real user turns with three entries visible, restricting
/// this branch to title/keyword terms cut 339 hits to 158 and raised measured
/// precision to ~87%, but it also dropped genuine body matches. The loose form
/// stays: the precision cost is carried until the store is large enough for the
/// document-frequency gate to do the work, instead of paying for it by removing
/// the ability to find an entry by what it says.
fn strong_match(entry: &MemoryEntryRecord, matched: &[String], stats: &CorpusStats) -> bool {
    if stats.documents < SEARCH_GATE_MIN_DOCUMENTS {
        return !matched.is_empty();
    }
    // A term rare enough to appear in almost no entry is evidence on its own,
    // wherever it sits: "量子" in a body still identifies the entry.
    if matched
        .iter()
        .any(|term| token_idf(stats, term) >= SEARCH_STRONG_IDF)
    {
        return true;
    }
    // Below that, a fragment that straddles two words ("人的" from "主人的语音")
    // is still rare and therefore still carries a high IDF, so rarity alone
    // cannot separate it from a real term. The title and keywords are
    // hand-written summaries: a term that appears in neither matched by accident.
    let title = entry.title.to_lowercase();
    let keywords = entry
        .keywords
        .as_deref()
        .map(str::to_lowercase)
        .unwrap_or_default();
    matched.iter().any(|term| {
        token_idf(stats, term) >= SEARCH_MIN_MATCH_IDF
            && (title.contains(term.as_str()) || keywords.contains(term.as_str()))
    })
}
/// BM25 scoring over the memory store.
/// - title hits are worth 3x a content hit, keywords 2x
/// - IDF uses the token's real document frequency, so a store-wide word such
///   as "喜欢" cannot outrank a specific one such as "国债"
/// - term frequency saturates at the BM25 `k1` curve
/// - length normalization uses the store's real average field lengths
/// - bridged synonyms carry half the weight of the user's own words
fn score_entry(entry: &MemoryEntryRecord, tokens: &[(String, f64)], stats: &CorpusStats) -> f64 {
    let title = entry.title.to_lowercase();
    let content = entry.content.to_lowercase();
    let keywords = entry
        .keywords
        .as_deref()
        .map(|k| k.to_lowercase())
        .unwrap_or_default();

    let title_len = title.chars().count().max(1) as f64;
    let content_len = content.chars().count().max(1) as f64;
    let keyword_len = keywords.chars().count().max(1) as f64;

    let k1 = 1.2;
    let b = 0.75;

    let mut score: f64 = 0.0;
    for (token, weight) in tokens {
        let title_tf = title.matches(token.as_str()).count().min(3) as f64;
        let content_tf = content.matches(token.as_str()).count().min(3) as f64;
        let keyword_tf = keywords.matches(token.as_str()).count().min(3) as f64;
        if title_tf == 0.0 && content_tf == 0.0 && keyword_tf == 0.0 {
            continue;
        }

        let idf = token_idf(stats, token);

        let title_norm = title_tf * (k1 + 1.0)
            / (title_tf + k1 * (1.0 - b + b * title_len / stats.avg_title_len));
        let content_norm = content_tf * (k1 + 1.0)
            / (content_tf + k1 * (1.0 - b + b * content_len / stats.avg_content_len));
        let keyword_norm = keyword_tf * (k1 + 1.0)
            / (keyword_tf + k1 * (1.0 - b + b * keyword_len / stats.avg_keyword_len));

        score += weight * idf * (3.0 * title_norm + 2.0 * keyword_norm + content_norm);
    }

    score
}

/// Keyword retrieval over the enabled entries visible to this project and
/// session. Uses simplified BM25 scoring: title hits outweigh body hits,
/// rare tokens score higher, and term frequency saturates.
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
    let all_visible = list_memories(db, project_path, session_id, true)?;
    let stats = corpus_stats(&all_visible, &tokens);
    let mut scored: Vec<(f64, MemoryEntryRecord)> = all_visible
        .into_iter()
        .filter_map(|entry| {
            let score = score_entry(&entry, &tokens, &stats);
            if score <= 0.0 {
                return None;
            }
            let matched = matched_terms(&entry, &tokens);
            strong_match(&entry, &matched, &stats).then_some((score, entry))
        })
        .collect();
    scored.sort_by(|left, right| {
        right
            .0
            .partial_cmp(&left.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| right.1.updated_at.cmp(&left.1.updated_at))
    });
    // A weak hit on one common token must not crowd the prompt. Keep only
    // results that are near the best one and clear the absolute minimum.
    if let Some((best, _)) = scored.first() {
        let floor = (best * SEARCH_RELATIVE_FLOOR).max(SEARCH_MIN_SCORE);
        scored.retain(|(score, _)| *score >= floor);
    }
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

/// The agent-facing memory tools. All of them are host-executed because the
/// store is host-owned; Main never forwards them to a plugin.
pub(crate) fn is_memory_tool(name: &str) -> bool {
    matches!(
        name,
        "MemorySearch" | "MemorySave" | "MemoryDelete" | "MemoryMerge"
    )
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
            let keywords = args.get("keywords").and_then(Value::as_str);
            let target_id = args
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty());
            // A save that names an existing entry edits it in place: the id
            // stays, and the entry keeps its original scope and mount state
            // unless the caller states otherwise. A save without a known id
            // still creates an unmounted entry, exactly as before.
            let existing = match target_id {
                Some(id) => load_entries(db)?.into_iter().find(|entry| entry.id == id),
                None => None,
            };
            let is_edit = existing.is_some();
            let default_scope = if project_path.is_some() {
                "project"
            } else {
                "global"
            };
            let scope_arg = args.get("scope").and_then(Value::as_str);
            let inherited_scope = existing.as_ref().map(|entry| entry.scope.as_str());
            let scope = match (scope_arg, inherited_scope) {
                (Some(explicit), _) => explicit,
                (None, Some(inherited)) => inherited,
                (None, None) => default_scope,
            };
            let record = save_memory(
                db,
                MemorySaveInput {
                    id: target_id,
                    title,
                    content,
                    keywords,
                    scope,
                    project_path: project_path.as_deref(),
                    session_id: Some(session_id),
                    enabled: if is_edit { None } else { Some(false) },
                    source: "agent",
                },
            )?;
            let mounted_after = record.enabled;
            Ok(json!({
                "entry": record,
                "updated": is_edit,
                "mounted": mounted_after,
                "hint": if is_edit {
                    "Updated in place: the memory id and its mount state are unchanged."
                } else {
                    "Saved as unmounted. The user must mount it on the Memory settings page before it is injected on every turn."
                },
            }))
        }
        "MemoryDelete" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("id required"))?;
            let deleted = delete_memory(db, id)?;
            Ok(json!({ "id": id, "deleted": deleted }))
        }
        "MemoryMerge" => {
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("content required"))?;
            let keep_id = args
                .get("keepId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("keepId required"))?;
            let ids: Vec<&str> = args
                .get("ids")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let title = args.get("title").and_then(Value::as_str).unwrap_or("");
            let keywords = args.get("keywords").and_then(Value::as_str);
            let merged = merge_memories(
                db,
                MemoryMergeInput {
                    ids: &ids,
                    keep_id,
                    title,
                    content,
                    keywords,
                },
            )?;
            Ok(json!({
                "id": merged.entry.id,
                "title": merged.entry.title,
                "removed": merged.removed,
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
                keywords: None,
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
    fn keywords_bridge_lexical_gaps_between_query_and_content() {
        let db = test_db();
        // Content says "猫咪" but the user queries "动物" — the literal bigrams
        // don't overlap, so without keywords this would be a zero-hit case.
        save_memory(
            &db,
            MemorySaveInput {
                id: None,
                title: "宠物与生活",
                content: "主人养了一只猫咪年糕，每天给它喂两次猫粮。",
                keywords: Some("动物 pet animal 猫科 小猫"),
                scope: "global",
                project_path: None,
                session_id: None,
                enabled: Some(true),
                source: "user",
            },
        )
        .unwrap();

        // Query "你喜欢什么动物" has bigrams 喜欢/什么/动物 — "动物" is in keywords.
        let hits = search_memories(&db, "你喜欢什么动物", None, None, None).unwrap();
        assert_eq!(
            hits.len(),
            1,
            "keywords bigram '动物' must bridge to the content"
        );
        assert_eq!(hits[0].title, "宠物与生活");
    }

    #[test]
    fn a_body_match_counts_when_the_store_is_small() {
        let db = test_db();
        // The title says nothing about deploying and there are no keywords, so
        // the body is the only place the query lands. That still counts.
        save(&db, "规则", "每周五不要部署。", "global");
        let hits = search_memories(&db, "部署", None, None, None).unwrap();
        assert_eq!(hits.len(), 1, "a body match is a real match");
    }

    #[test]
    fn semantic_bridge_extends_query_tokens_for_lexical_gap() {
        let db = test_db();
        // No keywords filled — pure content "猫咪年糕" — query "你喜欢什么动物"
        // still hits via the semantic bridge (动物 → includes 猫/猫咪 tokens).
        save_memory(
            &db,
            MemorySaveInput {
                id: None,
                title: "宠物与生活",
                content: "主人养了一只猫咪年糕，每天给它喂两次猫粮。",
                keywords: None,
                scope: "global",
                project_path: None,
                session_id: None,
                enabled: Some(true),
                source: "user",
            },
        )
        .unwrap();

        let hits = search_memories(&db, "你喜欢什么动物", None, None, None).unwrap();
        assert_eq!(
            hits.len(),
            1,
            "semantic bridge must reach '猫咪' from query '动物'"
        );
        assert_eq!(hits[0].title, "宠物与生活");

        // And query from the other direction also works.
        let reverse = search_memories(&db, "你的猫叫什么名字", None, None, None).unwrap();
        assert_eq!(
            reverse.len(),
            1,
            "semantic bridge must reach '动物' family from query '猫'"
        );
    }

    #[test]
    fn cjk_tokens_are_bigrams_not_the_whole_run() {
        let tokens = search_tokens("数据库迁移");
        let texts: Vec<&str> = tokens.iter().map(|(text, _)| text.as_str()).collect();
        for expected in ["数据", "据库", "库迁", "迁移"] {
            assert!(
                texts.contains(&expected),
                "missing bigram {expected} in {texts:?}"
            );
        }
        // The whole run can only ever match a memory that repeats the sentence
        // verbatim, so it must not consume a token slot.
        assert!(
            !texts.contains(&"数据库迁移"),
            "the whole CJK run must not be a token: {texts:?}"
        );
    }

    #[test]
    fn a_lone_cjk_character_stays_a_term() {
        let tokens = search_tokens("库");
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].0, "库");
    }

    #[test]
    fn a_stopword_run_drops_its_fragments_too() {
        assert!(search_tokens("为什么").is_empty());
        assert!(search_tokens("什么").is_empty());
        assert!(search_tokens("怎么").is_empty());
    }
    #[test]

    fn stopword_only_queries_return_nothing() {
        let db = test_db();
        save(&db, "闲聊", "你为什么喜欢这个？", "global");
        assert!(search_memories(&db, "什么", None, None, None)
            .unwrap()
            .is_empty());
        assert!(search_memories(&db, "为什么", None, None, None)
            .unwrap()
            .is_empty());
        assert!(search_memories(&db, "怎么办", None, None, None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn rare_tokens_outrank_store_wide_words() {
        let db = test_db();
        for index in 0..9 {
            save(
                &db,
                &format!("日常 {index}"),
                "主人喜欢记录每天的事情。",
                "global",
            );
        }
        save(&db, "常见", "主人今天也在。", "global");
        let rare = save(&db, "研究", "量子纠缠实验。", "global");

        // "主人" appears in ten entries, "量子" in one. A constant IDF would
        // rank by raw frequency; real IDF must let the rare token decide.
        let hits = search_memories(&db, "主人 量子", None, None, None).unwrap();
        assert_eq!(hits.len(), 1, "weak common-token hits are cut by the floor");
        assert_eq!(hits[0].id, rare.id);
    }

    #[test]
    fn delete_removes_one_entry_and_is_idempotent() {
        let db = test_db();
        let entry = save(&db, "Global rule", "Prefer pnpm.", "global");
        assert!(delete_memory(&db, &entry.id).unwrap());
        assert!(!delete_memory(&db, &entry.id).unwrap());
        assert!(list_memories(&db, None, None, true).unwrap().is_empty());
    }

    #[test]
    fn saving_with_an_existing_id_rewrites_in_place() {
        let db = test_db();
        let entry = save(&db, "Rule", "Prefer pnpm.", "global");
        let mounted = set_memory_enabled(&db, &entry.id, true).unwrap();
        assert!(mounted.enabled);

        let updated = save_memory(
            &db,
            MemorySaveInput {
                id: Some(&entry.id),
                title: "Rule v2",
                content: "Prefer pnpm everywhere.",
                keywords: Some("package manager"),
                scope: "global",
                project_path: None,
                session_id: None,
                enabled: None,
                source: "agent",
            },
        )
        .unwrap();

        let all = list_memories(&db, None, None, true).unwrap();
        assert_eq!(all.len(), 1, "editing must not add a second entry");
        assert_eq!(updated.id, entry.id, "the id survives an edit");
        assert_eq!(updated.title, "Rule v2");
        assert_eq!(updated.content, "Prefer pnpm everywhere.");
        assert_eq!(
            updated.created_at, entry.created_at,
            "creation time is kept"
        );
        assert!(
            updated.enabled,
            "an edit must not unmount an entry that the user mounted"
        );
    }

    #[test]
    fn merging_keeps_the_chosen_identity_and_drops_the_rest() {
        let db = test_db();
        let first = save(&db, "提交规范", "提交必须写版本号。", "global");
        let second = save(&db, "提交要求", "提交要写改动说明。", "global");
        let third = save(&db, "提交格式", "commit message 用英文。", "global");
        set_memory_enabled(&db, &first.id, true).unwrap();
        let before = list_memories(&db, None, None, true).unwrap().len();

        let outcome = merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[&first.id, &second.id, &third.id],
                keep_id: &first.id,
                title: "提交规范",
                content: "提交必须写版本号、改动说明，message 用英文。",
                keywords: Some("提交 commit"),
            },
        )
        .unwrap();

        assert_eq!(outcome.entry.id, first.id, "the chosen id survives");
        assert_eq!(
            outcome.entry.created_at, first.created_at,
            "creation time survives"
        );
        assert!(outcome.entry.enabled, "the mount switch survives");
        assert_eq!(outcome.entry.title, "提交规范");
        assert_eq!(outcome.removed.len(), 2);
        assert_eq!(
            list_memories(&db, None, None, true).unwrap().len(),
            before - 2,
            "exactly two entries are gone"
        );
    }

    #[test]
    fn merging_refuses_a_keep_id_outside_the_set() {
        let db = test_db();
        let only = save(&db, "规则", "只此一条。", "global");
        let err = merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[&only.id],
                keep_id: "not-in-the-set",
                title: "规则",
                content: "改写。",
                keywords: None,
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("keep id"));
        let after = list_memories(&db, None, None, true).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].content, "只此一条。", "nothing was written");
    }

    #[test]
    fn merging_refuses_an_unknown_id_without_partial_writes() {
        let db = test_db();
        let first = save(&db, "规则一", "原文一。", "global");
        let second = save(&db, "规则二", "原文二。", "global");
        let ghost = String::from("00000000-0000-0000-0000-000000000000");
        let err = merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[&first.id, &second.id, ghost.as_str()],
                keep_id: &first.id,
                title: "合并",
                content: "合并后的内容。",
                keywords: None,
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("memory not found"));
        let after = list_memories(&db, None, None, true).unwrap();
        assert_eq!(after.len(), 2, "no entry was removed");
        assert!(after.iter().any(|entry| entry.content == "原文一。"));
        assert!(after.iter().any(|entry| entry.content == "原文二。"));
    }

    #[test]
    fn merging_refuses_an_empty_set() {
        let db = test_db();
        save(&db, "规则", "原文。", "global");
        let err = merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[],
                keep_id: "anything",
                title: "合并",
                content: "内容。",
                keywords: None,
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("at least one id"));
        assert_eq!(list_memories(&db, None, None, true).unwrap().len(), 1);
    }

    #[test]
    fn merging_a_single_entry_only_rewrites_it() {
        let db = test_db();
        let only = save(&db, "规则", "原文。", "global");
        let outcome = merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[&only.id],
                keep_id: &only.id,
                title: "规则 v2",
                content: "改写后的内容。",
                keywords: None,
            },
        )
        .unwrap();
        assert!(outcome.removed.is_empty(), "nothing was deleted");
        let after = list_memories(&db, None, None, true).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].id, only.id);
        assert_eq!(after[0].content, "改写后的内容。");
    }

    #[test]
    fn merging_ignores_ids_outside_the_chosen_set() {
        let db = test_db();
        let target = save(&db, "目标", "原文。", "global");
        let bystander = save(&db, "旁观", "不该被碰。", "global");
        merge_memories(
            &db,
            MemoryMergeInput {
                ids: &[&target.id],
                keep_id: &target.id,
                title: "目标 v2",
                content: "改写。",
                keywords: None,
            },
        )
        .unwrap();
        let after = list_memories(&db, None, None, true).unwrap();
        assert_eq!(after.len(), 2, "an entry outside the set is untouched");
        assert!(after
            .iter()
            .any(|entry| entry.id == bystander.id && entry.content == "不该被碰。"));
    }

    #[test]
    fn saving_with_an_unknown_id_creates_an_unmounted_entry() {
        let db = test_db();
        let record = save_memory(
            &db,
            MemorySaveInput {
                id: Some("missing-id"),
                title: "",
                content: "New rule.",
                keywords: None,
                scope: "global",
                project_path: None,
                session_id: None,
                // The agent tool passes Some(false) for any save that is not an
                // edit, so an unknown id lands as a new unmounted entry.
                enabled: Some(false),
                source: "agent",
            },
        )
        .unwrap();

        assert_eq!(record.id, "missing-id");
        assert!(!record.enabled, "a newly created entry starts unmounted");
        assert_eq!(list_memories(&db, None, None, true).unwrap().len(), 1);
    }

    #[test]
    fn the_agent_facing_delete_tool_is_routed_to_memory() {
        assert!(is_memory_tool("MemorySearch"));
        assert!(is_memory_tool("MemorySave"));
        assert!(is_memory_tool("MemoryDelete"));
        assert!(
            is_memory_tool("MemoryMerge"),
            "merging is a store operation, not a caller-side loop over save and delete"
        );
        assert!(
            !is_memory_tool("GitStatus"),
            "unrelated tools must not be routed to the memory store"
        );
    }
}

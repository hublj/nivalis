//! The project's worktree list, read for the operator rather than for git.
//!
//! The isolated-session machinery creates and removes worktrees, but nothing
//! ever told the reader that they exist: a project could carry four checkouts
//! and the app would show none of them. This module answers exactly that
//! question — which worktrees this repository has, where each one lives, what
//! branch it holds and how much uncommitted work sits in it.
//!
//! Read-only by construction: `worktree list` and `status` write nothing.

use std::path::{Path, PathBuf};

use anyhow::{anyhow, Result};
use serde::Serialize;

use super::git::GitRunner;

/// One checkout of the repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    /// Absolute path, exactly as git reports it.
    pub path: String,
    /// Short branch name; absent for a detached HEAD.
    pub branch: Option<String>,
    /// Short commit id.
    pub head: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    /// The checkout the project itself opens, as opposed to a session worktree.
    pub is_project_root: bool,
    /// Git still lists it, but the directory is gone.
    pub missing: bool,
    /// Uncommitted files here. Counted with the same porcelain rules the
    /// composer badge uses, so both surfaces agree.
    pub dirty_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeOverview {
    pub repo_name: Option<String>,
    pub worktrees: Vec<WorktreeEntry>,
}

/// Read the repository's worktree list and each checkout's dirty count.
pub async fn overview(git: &GitRunner, project_path: &Path) -> Result<WorktreeOverview> {
    let raw = git
        .run(project_path, &["worktree", "list", "--porcelain", "-z"])
        .await
        .map_err(|error| anyhow!("git worktree list failed: {error}"))?;
    let mut worktrees = parse(&raw);

    let root = project_path
        .canonicalize()
        .unwrap_or_else(|_| project_path.to_path_buf());
    for entry in &mut worktrees {
        // A stale entry stays visible: hiding it would let a broken checkout
        // survive unnoticed, which is the opposite of the point.
        let path = PathBuf::from(&entry.path);
        entry.is_project_root = same_dir(&path, &root);
        if !path.is_dir() {
            entry.missing = true;
            continue;
        }
        entry.dirty_count = dirty_count(git, &path).await;
    }

    Ok(WorktreeOverview {
        repo_name: root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned()),
        worktrees,
    })
}

/// Parse `git worktree list --porcelain -z`.
///
/// Fields are NUL-terminated and records are separated by an extra NUL, so the
/// whole output is one flat NUL-separated stream whose empty field marks the
/// end of a record. A worktree path may contain spaces or non-ASCII text, which
/// is exactly why the field separator cannot be a newline.
pub(crate) fn parse(raw: &str) -> Vec<WorktreeEntry> {
    let mut entries = Vec::new();
    let mut current = WorktreeEntry {
        path: String::new(),
        branch: None,
        head: None,
        detached: false,
        bare: false,
        locked: false,
        is_project_root: false,
        missing: false,
        dirty_count: 0,
    };

    for field in raw.split('\0') {
        if field.is_empty() {
            // An empty field closes the record. Two in a row (the separator)
            // would otherwise append an empty entry, so `path` gates it.
            if !current.path.is_empty() {
                entries.push(current);
                current = WorktreeEntry {
                    path: String::new(),
                    branch: None,
                    head: None,
                    detached: false,
                    bare: false,
                    locked: false,
                    is_project_root: false,
                    missing: false,
                    dirty_count: 0,
                };
            }
            continue;
        }
        if let Some(path) = field.strip_prefix("worktree ") {
            current.path = path.to_string();
        } else if let Some(sha) = field.strip_prefix("HEAD ") {
            current.head = Some(sha.chars().take(7).collect());
        } else if let Some(reference) = field.strip_prefix("branch ") {
            current.branch = Some(
                reference
                    .strip_prefix("refs/heads/")
                    .unwrap_or(reference)
                    .to_string(),
            );
        } else if field == "detached" {
            current.detached = true;
        } else if field == "bare" {
            current.bare = true;
        } else if field == "locked" || field.starts_with("locked ") {
            current.locked = true;
        }
    }
    if !current.path.is_empty() {
        entries.push(current);
    }
    entries
}

async fn dirty_count(git: &GitRunner, path: &Path) -> u32 {
    match git
        .run(
            path,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        )
        .await
    {
        Ok(output) => output
            .split('\0')
            .filter(|entry| entry.len() > 3)
            .count() as u32,
        // A checkout git can no longer read is reported as clean here; the
        // missing flag already carries the real problem.
        Err(_) => 0,
    }
}

fn same_dir(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

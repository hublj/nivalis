//! Change capture for shell commands.
//!
//! `review` snapshots the single file a `Write`/`Edit` tool names in its
//! arguments. A shell command names nothing, so the only honest way to know
//! what it touched is to compare the working tree around the call. This module
//! owns that comparison and hands each changed file to `review`'s own store, so
//! a command-line edit renders exactly like a tool edit — same card, same line
//! numbers, same rollback.
//!
//! The comparison leans on git instead of walking the tree: it pins the whole
//! working tree to a commit object without touching it, and the later diff is
//! precisely "what this command changed".

use std::path::{Path, PathBuf};

use crate::review::{self, ReviewChange};
use crate::session_worktrees::git::GitRunner;

/// The working tree as it stood just before a shell command ran.
#[derive(Debug, Clone)]
pub struct Baseline {
    /// Commit object holding that tree; `HEAD` when the tree was clean.
    marker: String,
    /// Unfinished files that already existed, so a pre-existing untracked file
    /// is not reported as this command's creation.
    untracked: Vec<String>,
    /// Repository root. A session may be rooted in a subdirectory, and git
    /// resolves both a diff path and a `show` path against this root, so every
    /// command and every read here uses it instead of the session root.
    repo_root: PathBuf,
}

/// Take the before-picture. `None` means "cannot compare here": not a
/// repository, no commit to stand on, or a git that is missing or failing.
/// The tool keeps running; only the capture is lost.
pub async fn baseline(git: &GitRunner, root: &Path) -> Option<Baseline> {
    let inside = git
        .run(root, &["rev-parse", "--is-inside-work-tree"])
        .await
        .ok()?;
    if inside.trim() != "true" {
        return None;
    }
    let repo_root = git
        .run(root, &["rev-parse", "--show-toplevel"])
        .await
        .ok()?
        .trim()
        .to_string();
    if repo_root.is_empty() {
        return None;
    }
    let repo_root = PathBuf::from(repo_root);
    // An unborn HEAD has nothing to diff against; `stash create` would still
    // succeed but the marker would be empty and every later read would fail.
    git.run(&repo_root, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
        .await
        .ok()?;
    let marker = git
        .run(&repo_root, &["stash", "create"])
        .await
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "HEAD".to_string());
    let untracked = untracked_paths(git, &repo_root).await;
    Some(Baseline {
        marker,
        untracked,
        repo_root,
    })
}

/// Every file this command changed since `baseline`, recorded as review
/// evidence. Failures degrade to an empty list: losing the capture never
/// fails the command itself.
pub async fn collect(
    git: &GitRunner,
    data_dir: &Path,
    session_id: &str,
    message_id: &str,
    baseline: &Baseline,
) -> Vec<ReviewChange> {
    let repo_root = baseline.repo_root.as_path();
    let mut paths: Vec<String> = Vec::new();
    if let Ok(output) = git
        .run(
            repo_root,
            &[
                "diff",
                "--name-only",
                "-z",
                "--no-renames",
                &baseline.marker,
            ],
        )
        .await
    {
        for entry in output.split('\0') {
            let path = entry.trim().replace('\\', "/");
            if !path.is_empty() && !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    // New files are invisible to `git diff` until they are staged, so the
    // untracked list supplies them - minus whatever was already there.
    for path in untracked_paths(git, repo_root).await {
        if !baseline.untracked.contains(&path) && !paths.contains(&path) {
            paths.push(path);
        }
    }

    let mut changes = Vec::new();
    for path in paths {
        if skip_path(&path) {
            continue;
        }
        let before = git
            .run(repo_root, &["show", &format!("{}:{}", baseline.marker, path)])
            .await
            .ok()
            // git stores LF; the working tree may not. Normalising both sides
            // keeps a line-ending convention from reading as a whole-file edit.
            .map(|text| text.replace('\r', ""));
        let after = std::fs::read(repo_root.join(&path))
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .map(|text| text.replace('\r', ""));
        match (&before, &after) {
            (None, None) => continue,
            (Some(before), Some(after)) if before == after => continue,
            _ => {}
        }
        match review::record_external_change(
            data_dir,
            session_id,
            message_id,
            repo_root,
            &path,
            before.as_deref(),
            after.as_deref(),
        ) {
            Ok(change) => {
                if change.binary || change.truncated || !change.hunks.is_empty() {
                    changes.push(change);
                }
            }
            Err(error) => tracing::warn!(
                session_id = %session_id,
                message_id = %message_id,
                path = %path,
                error = %error,
                "shell change capture failed"
            ),
        }
    }
    changes
}

async fn untracked_paths(git: &GitRunner, root: &Path) -> Vec<String> {
    let Ok(output) = git
        .run(
            root,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        )
        .await
    else {
        return Vec::new();
    };
    output
        .split('\0')
        .filter(|entry| entry.len() > 3 && entry.starts_with("??"))
        .map(|entry| entry[3..].trim().replace('\\', "/"))
        .filter(|path| !path.is_empty())
        .collect()
}

/// Version-control internals and dependency trees are never the point of a
/// capture; a blocked file is refused outright.
fn skip_path(path: &str) -> bool {
    if path.starts_with(".git/") || path.contains("/.git/") {
        return true;
    }
    if path.starts_with("node_modules/") || path.contains("/node_modules/") {
        return true;
    }
    crate::tools::ignore_rules::is_sensitive_path(Path::new(path))
}

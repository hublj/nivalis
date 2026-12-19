//! Behaviour of the shell-command change capture.
//!
//! The capture is the only thing standing between "the assistant ran a command"
//! and "the reader can see which file it rewrote", so each state a command can
//! leave behind - edited, created, deleted, untouched - is pinned here.

use crate::bash_review::{baseline, collect};
use crate::session_worktrees::git::GitRunner;
use std::path::Path;

fn git_available() -> bool {
    std::process::Command::new("git")
        .arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn run_git(dir: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        // A test repository must not depend on the machine's git identity.
        .args(["-c", "user.name=T", "-c", "user.email=t@example.invalid"])
        .args(args)
        .current_dir(dir)
        .status()
        .expect("git runs");
    assert!(status.success(), "git {args:?} failed");
}

fn repository() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    run_git(dir.path(), &["init", "-q"]);
    std::fs::write(dir.path().join("notes.md"), "one\ntwo\nthree\n").unwrap();
    run_git(dir.path(), &["add", "-A"]);
    run_git(dir.path(), &["commit", "-q", "-m", "init"]);
    dir
}

fn texts_of(change: &serde_json::Value) -> Vec<String> {
    change["hunks"]
        .as_array()
        .map(|hunks| {
            hunks
                .iter()
                .flat_map(|hunk| {
                    hunk["lines"]
                        .as_array()
                        .map(|lines| {
                            lines
                                .iter()
                                .filter_map(|line| line["text"].as_str().map(str::to_string))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn a_shell_edit_keeps_its_lines() {
    if !git_available() {
        return;
    }
    let dir = repository();
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();
    let before = baseline(&git, dir.path()).await.expect("repository");

    std::fs::write(dir.path().join("notes.md"), "one\nTWO\nthree\n").unwrap();

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert_eq!(changes.len(), 1, "one file changed");
    let value = serde_json::to_value(&changes[0]).unwrap();
    assert_eq!(value["path"], "notes.md");
    assert_eq!(value["status"], "modified");
    assert_eq!(value["additions"], 1);
    assert_eq!(value["deletions"], 1);
    assert_eq!(value["reversible"], true, "the before image is kept");
    let texts = texts_of(&value);
    assert!(
        texts.iter().any(|text| text == "TWO"),
        "the new line is shown"
    );
    assert!(
        texts.iter().any(|text| text == "two"),
        "the old line is shown"
    );
}

#[tokio::test]
async fn a_shell_creation_is_an_addition() {
    if !git_available() {
        return;
    }
    let dir = repository();
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();
    let before = baseline(&git, dir.path()).await.expect("repository");

    std::fs::write(dir.path().join("fresh.md"), "alpha\nbeta\n").unwrap();

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert_eq!(changes.len(), 1);
    let value = serde_json::to_value(&changes[0]).unwrap();
    assert_eq!(value["path"], "fresh.md");
    assert_eq!(value["status"], "added");
    assert_eq!(value["additions"], 2);
    assert_eq!(value["deletions"], 0);
}

#[tokio::test]
async fn a_shell_deletion_keeps_its_lines() {
    if !git_available() {
        return;
    }
    let dir = repository();
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();
    let before = baseline(&git, dir.path()).await.expect("repository");

    std::fs::remove_file(dir.path().join("notes.md")).unwrap();

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert_eq!(changes.len(), 1);
    let value = serde_json::to_value(&changes[0]).unwrap();
    assert_eq!(value["status"], "deleted");
    assert_eq!(value["deletions"], 3);
    assert_eq!(value["additions"], 0);
}

#[tokio::test]
async fn a_quiet_command_records_nothing() {
    if !git_available() {
        return;
    }
    let dir = repository();
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();
    let before = baseline(&git, dir.path()).await.expect("repository");

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert!(changes.is_empty(), "a read-only command leaves no record");
}

#[tokio::test]
async fn an_existing_untracked_file_is_not_claimed() {
    if !git_available() {
        return;
    }
    let dir = repository();
    std::fs::write(dir.path().join("draft.md"), "already here\n").unwrap();
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();
    let before = baseline(&git, dir.path()).await.expect("repository");

    // The command only edits the tracked file; the untracked one was already
    // present before the call and must not be claimed by it.
    std::fs::write(dir.path().join("notes.md"), "one\ntwo\nthree\nfour\n").unwrap();

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert_eq!(changes.len(), 1);
    let value = serde_json::to_value(&changes[0]).unwrap();
    assert_eq!(value["path"], "notes.md");
}

#[tokio::test]
async fn a_plain_folder_has_no_baseline() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    assert!(baseline(&GitRunner::default(), dir.path()).await.is_none());
}

#[tokio::test]
async fn a_subdirectory_session_reports_repository_paths() {
    if !git_available() {
        return;
    }
    // A session may be rooted in a subdirectory of the repository. Paths must
    // still be repository-relative, or a diff path and a `show` path name two
    // different files and the panel invents a deletion.
    let dir = repository();
    let nested = dir.path().join("apps");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(nested.join("readme.md"), "outer\n").unwrap();
    run_git(dir.path(), &["add", "-A"]);
    run_git(dir.path(), &["commit", "-q", "-m", "nested"]);
    let data = tempfile::tempdir().unwrap();
    let git = GitRunner::default();

    let before = baseline(&git, &nested).await.expect("repository");
    std::fs::write(nested.join("readme.md"), "outer\ninner\n").unwrap();

    let changes = collect(&git, data.path(), "session", "call", &before).await;
    assert_eq!(changes.len(), 1, "only the edited file is reported");
    let value = serde_json::to_value(&changes[0]).unwrap();
    assert_eq!(value["path"], "apps/readme.md");
    assert_eq!(value["status"], "modified");
    assert_eq!(value["additions"], 1);
}

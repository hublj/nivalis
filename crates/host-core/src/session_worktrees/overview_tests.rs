//! Reading the worktree list: the parser first, then a real repository.

use super::overview::{overview, parse};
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
        .args(["-c", "user.name=T", "-c", "user.email=t@example.invalid"])
        .args(args)
        .current_dir(dir)
        .status()
        .expect("git runs");
    assert!(status.success(), "git {args:?} failed");
}

/// Two records, one of them under a path with a non-ASCII name, which is the
/// case a newline-separated parser would split wrongly.
const TWO_RECORDS: &str = concat!(
    "worktree D:/a/nivalis-source\0HEAD 025e7f37185d91107a179845ea309f05a71517d3\0",
    "branch refs/heads/main\0\0",
    "worktree C:/p/xueer/雪儿\0HEAD 523f34d9d174ce27a16e4d2560d7158f6ddd9ba5\0",
    "branch refs/heads/hublj/雪儿\0\0",
);

#[test]
fn two_records_keep_their_own_fields() {
    let entries = parse(TWO_RECORDS);
    assert_eq!(entries.len(), 2, "one entry per record");
    assert_eq!(entries[0].path, "D:/a/nivalis-source");
    assert_eq!(entries[0].branch.as_deref(), Some("main"));
    assert_eq!(entries[0].head.as_deref(), Some("025e7f3"));
    assert_eq!(entries[1].path, "C:/p/xueer/雪儿");
    assert_eq!(entries[1].branch.as_deref(), Some("hublj/雪儿"));
    assert!(!entries[0].detached);
}

#[test]
fn a_detached_locked_bare_entry_is_named_as_such() {
    let raw = concat!(
        "worktree D:/a/repo\0HEAD abcdef1234567890\0bare\0\0",
        "worktree D:/a/locked\0HEAD fedcba9876543210\0detached\0locked reason here\0\0",
    );
    let entries = parse(raw);
    assert_eq!(entries.len(), 2);
    assert!(entries[0].bare);
    assert!(entries[1].detached);
    assert!(entries[1].locked);
    assert_eq!(entries[1].branch, None, "a detached head has no branch");
}

#[test]
fn empty_output_lists_nothing() {
    assert!(parse("").is_empty());
}

#[tokio::test]
async fn a_repository_reports_the_checkout_the_project_opens() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("main");
    std::fs::create_dir_all(&root).unwrap();
    run_git(&root, &["init", "-q", "-b", "main"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    run_git(&root, &["add", "-A"]);
    run_git(&root, &["commit", "-q", "-m", "init"]);

    let sibling = dir.path().join("second checkout");
    run_git(
        &root,
        &["worktree", "add", "-q", "-b", "feat/second", sibling.to_str().unwrap()],
    );
    std::fs::write(sibling.join("b.txt"), "dirty\n").unwrap();

    let state = overview(&GitRunner::default(), &root).await.unwrap();
    assert_eq!(state.worktrees.len(), 2, "both checkouts are listed");

    let project = state
        .worktrees
        .iter()
        .find(|entry| entry.is_project_root)
        .expect("exactly one checkout is the project root");
    assert_eq!(project.branch.as_deref(), Some("main"));
    assert_eq!(project.dirty_count, 0, "the project checkout is clean");

    let other = state
        .worktrees
        .iter()
        .find(|entry| !entry.is_project_root)
        .expect("the sibling checkout is listed too");
    assert_eq!(other.branch.as_deref(), Some("feat/second"));
    assert_eq!(other.dirty_count, 1, "its uncommitted file is counted");
    assert!(other.path.contains("second checkout"), "spaces survive the round trip");
    assert!(!other.missing);
}

#[tokio::test]
async fn a_plain_folder_reports_an_error_not_a_list() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    assert!(overview(&GitRunner::default(), dir.path()).await.is_err());
}

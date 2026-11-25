//! Integration coverage for the native Git tools. Every case runs a real git
//! binary in a throwaway repository: parsing porcelain output and replaying a
//! checkpoint are exactly the things a mocked runner would get wrong.

use serde_json::{json, Value};

use super::executor::HardenedGit;
use super::tools::{
    git_add, git_checkpoint, git_commit, git_diff, git_init, git_log, git_rollback, git_status,
};
use crate::session_worktrees::test_support::init_repo;

fn no_args() -> Value {
    json!({})
}

#[tokio::test]
async fn dispatch_reaches_the_tool_through_the_blocking_pool() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    // This is the same entry point the `tools.execute` RPC uses, so it also
    // proves the async git body can be driven from a blocking-pool thread.
    let result = crate::tools::execute_tool(
        Some(&repo),
        None,
        "GitStatus",
        &json!({}),
        5_000,
    )
    .await;
    assert!(result.ok, "dispatch failed: {:?}", result.content);
    assert_eq!(result.content["isRepository"], true);
}

#[tokio::test]
async fn status_reports_structured_state_and_degrades_outside_a_repository() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();

    let value = git_status(&git, &repo, &no_args()).await.unwrap();
    assert_eq!(value["isRepository"], true);
    assert_eq!(value["branch"], "main");
    assert_eq!(value["hasCommits"], true);
    assert_eq!(value["head"].as_str().unwrap().len(), 40);
    assert_eq!(value["unstaged"], 0);

    std::fs::write(repo.join("new.txt"), "new\n").unwrap();
    let value = git_status(&git, &repo, &no_args()).await.unwrap();
    assert_eq!(value["untracked"], 1);
    assert_eq!(value["files"][0]["status"], "??");

    let plain = tempfile::tempdir().unwrap();
    let value = git_status(&git, plain.path(), &no_args()).await.unwrap();
    assert_eq!(value["isRepository"], false);
    assert!(value.get("files").is_none());
}

#[tokio::test]
async fn init_is_idempotent_and_add_refuses_an_empty_file_list() {
    let dir = tempfile::tempdir().unwrap();
    let git = HardenedGit::new();

    let value = git_init(&git, dir.path(), &no_args()).await.unwrap();
    assert_eq!(value["initialized"], true);
    assert_eq!(value["toplevel"].as_str().unwrap().is_empty(), false);
    let value = git_init(&git, dir.path(), &no_args()).await.unwrap();
    assert_eq!(value["initialized"], false);
    assert_eq!(value["alreadyRepository"], true);

    let error = git_add(&git, dir.path(), &json!({ "files": [] }))
        .await
        .unwrap_err();
    assert!(error.contains("必须指定 files"), "{error}");
}

#[tokio::test]
async fn commit_uses_plumbing_and_log_returns_the_new_head() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();
    std::fs::write(repo.join("a.txt"), "hello\n").unwrap();

    let value = git_commit(
        &git,
        &repo,
        &json!({ "message": "add a", "files": ["a.txt"] }),
    )
    .await
    .unwrap();
    assert_eq!(value["hash"].as_str().unwrap().len(), 40);
    assert_eq!(value["subject"], "add a");
    assert_eq!(value["files"][0], "a.txt");

    let log = git_log(&git, &repo, &json!({ "limit": 1000 }))
        .await
        .unwrap();
    let entries = log["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["subject"], "add a");
    assert_eq!(entries[0]["author"], "PI Test");
    assert!(entries[0]["timestamp"].as_i64().unwrap() > 0);
}

#[tokio::test]
async fn first_commit_uses_the_empty_tree_base_and_zero_old_hash() {
    let dir = tempfile::tempdir().unwrap();
    let git = HardenedGit::new();
    git_init(&git, dir.path(), &no_args()).await.unwrap();
    // commit-tree still needs an author identity; a freshly initialised
    // repository has none unless the machine has a global git config.
    git.run_screened(dir.path(), &["config", "user.name", "Xueer Test"])
        .await
        .unwrap();
    git.run_screened(dir.path(), &["config", "user.email", "xueer-test@example.invalid"])
        .await
        .unwrap();
    std::fs::write(dir.path().join("first.txt"), "first\n").unwrap();

    let value = git_commit(
        &git,
        dir.path(),
        &json!({ "message": "initial", "files": ["first.txt"] }),
    )
    .await
    .unwrap();
    assert_eq!(value["subject"], "initial");
    assert_eq!(value["files"][0], "first.txt");
    assert_eq!(git_log(&git, dir.path(), &no_args()).await.unwrap()["entries"][0]["subject"], "initial");
}

#[tokio::test]
async fn commit_gate_blocks_secret_content_and_sensitive_file_names() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();
    std::fs::write(repo.join("secret.txt"), "DB_PASSWORD=hunter2\n").unwrap();
    let error = git_commit(
        &git,
        &repo,
        &json!({ "message": "bad", "files": ["secret.txt"] }),
    )
    .await
    .unwrap_err();
    assert!(error.contains("已阻止提交"), "{error}");

    let other = tempfile::tempdir().unwrap();
    let repo = init_repo(other.path());
    std::fs::write(repo.join(".env"), "TOKEN=abcdef\n").unwrap();
    let error = git_commit(
        &git,
        &repo,
        &json!({ "message": "bad", "files": [".env"] }),
    )
    .await
    .unwrap_err();
    assert!(error.contains("已阻止提交"), "{error}");
}

#[tokio::test]
async fn commit_requires_a_non_empty_bounded_message() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();
    let error = git_commit(&git, &repo, &json!({ "message": "  " }))
        .await
        .unwrap_err();
    assert!(error.contains("不能为空"), "{error}");

    let error = git_commit(&git, &repo, &json!({ "message": "x".repeat(8_001) }))
        .await
        .unwrap_err();
    assert!(error.contains("超过"), "{error}");
}

#[tokio::test]
async fn diff_redacts_credentials_and_honours_the_byte_budget() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();
    std::fs::write(repo.join("secret.txt"), "DB_PASSWORD=hunter2\n").unwrap();
    git_add(&git, &repo, &json!({ "files": ["secret.txt"] }))
        .await
        .unwrap();

    let value = git_diff(&git, &repo, &json!({ "staged": true }))
        .await
        .unwrap();
    let text = value["diff"].as_str().unwrap();
    assert!(!text.contains("hunter2"), "{text}");
    assert_eq!(value["truncated"], false);

    // An untracked file never appears in `git diff`; edit the tracked file so
    // the byte budget is actually exercised.
    std::fs::write(repo.join("README.md"), "x".repeat(2_000)).unwrap();
    let value = git_diff(
        &git,
        &repo,
        &json!({ "file": "README.md", "maxBytes": 100 }),
    )
    .await
    .unwrap();
    assert_eq!(value["truncated"], true);
    assert!(value["diff"].as_str().unwrap().len() <= 100);
}

#[tokio::test]
async fn checkpoint_and_rollback_save_the_dirty_worktree() {
    let dir = tempfile::tempdir().unwrap();
    let repo = init_repo(dir.path());
    let git = HardenedGit::new();
    // `git stash create` only freezes tracked changes; use the file already
    // committed by init_repo so the checkpoint really captures an edit.
    std::fs::write(repo.join("README.md"), "v1\n").unwrap();

    let checkpoint = git_checkpoint(&git, &repo, &json!({ "label": "before edit" }))
        .await
        .unwrap();
    assert_eq!(checkpoint["hasChanges"], true);
    assert_eq!(checkpoint["label"], "before-edit");
    let reference = checkpoint["ref"].as_str().unwrap();
    assert!(reference.starts_with("refs/xueer/checkpoints/"), "{reference}");

    std::fs::write(repo.join("README.md"), "v2\n").unwrap();
    let rolled = git_rollback(&git, &repo, &json!({ "ref": reference }))
        .await
        .unwrap();
    assert_eq!(rolled["savedWorktree"].as_str().unwrap().len(), 40);
    // Git for Windows may check the file back out with CRLF.
    let restored = std::fs::read_to_string(repo.join("README.md"))
        .unwrap()
        .replace("\r\n", "\n");
    assert_eq!(restored, "v1\n");

    let error = git_rollback(&git, &repo, &no_args()).await.unwrap_err();
    assert!(error.contains("必须指定 checkpoint 或 ref"), "{error}");
}

//! End-to-end check that a shell command's file edits reach the tool result.
//!
//! This is the exact payload the work panel reads: `tools.execute` returns the
//! result, its `reviews` carry one change card per file. A unit test over the
//! comparison alone would not prove the capture is wired into the tool call,
//! and that wiring is the whole point of the feature.

use super::*;
use tempfile::{tempdir, TempDir};

#[cfg(windows)]
const APPEND_A_LINE: &str = "Add-Content -Path notes.md -Value 'four'";
#[cfg(not(windows))]
const APPEND_A_LINE: &str = "printf 'four\\n' >> notes.md";

#[cfg(windows)]
const WRITE_NOTHING: &str = "Write-Output 'nothing to see'";
#[cfg(not(windows))]
const WRITE_NOTHING: &str = "echo 'nothing to see'";

fn run_git(dir: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.invalid"])
        .args(args)
        .current_dir(dir)
        .status()
        .expect("git runs");
    assert!(status.success(), "git {args:?} failed");
}

struct Fixture {
    #[allow(dead_code)]
    data: TempDir,
    root: TempDir,
    session: String,
    state: Arc<Mutex<AppState>>,
}

impl Fixture {
    async fn new() -> Self {
        let data = tempdir().unwrap();
        let root = tempdir().unwrap();
        run_git(root.path(), &["init", "-q"]);
        std::fs::write(root.path().join("notes.md"), "one\ntwo\nthree\n").unwrap();
        run_git(root.path(), &["add", "-A"]);
        run_git(root.path(), &["commit", "-q", "-m", "init"]);

        let mut app = AppState::open(data.path()).unwrap();
        app.handshook = true;
        let state = Arc::new(Mutex::new(app));
        let result = handle_request(
            state.clone(),
            "session.create",
            json!({"mode": "agent", "projectPath": root.path().to_string_lossy()}),
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap();
        let session = result["id"]
            .as_str()
            .or_else(|| result["session"]["id"].as_str())
            .unwrap()
            .to_owned();
        // A shell command needs an approving mode; without this the tool waits
        // on a permission answer that this fixture never delivers.
        handle_request(
            state.clone(),
            "session.configure",
            json!({"id": session, "mode": "agent", "permissionMode": "auto"}),
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap();
        Self {
            data,
            root,
            session,
            state,
        }
    }

    async fn bash(&self, call_id: &str, command: &str) -> Value {
        let shell = crate::tools::shell::default_shell_id();
        handle_request(
            self.state.clone(),
            "tools.execute",
            json!({
                "sessionId": self.session,
                "toolCallId": call_id,
                "toolName": "Bash",
                "args": { "command": command },
                "expectedCommandShellId": shell,
                "expectedCommandShellDialect": crate::tools::shell::dialect_for_id(shell),
                "mode": "agent"
            }),
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn a_shell_edit_reaches_the_result() {
    let fixture = Fixture::new().await;
    let result = fixture.bash("call-1", APPEND_A_LINE).await;

    assert_eq!(result["ok"], true, "the command ran: {result}");
    let reviews = result["content"]["reviews"]
        .as_array()
        .unwrap_or_else(|| panic!("a shell edit must carry reviews: {result}"));
    assert_eq!(reviews.len(), 1, "one file changed: {reviews:?}");
    assert_eq!(reviews[0]["path"], "notes.md");
    assert_eq!(reviews[0]["status"], "modified");
    assert_eq!(reviews[0]["additions"], 1);
    assert_eq!(reviews[0]["deletions"], 0);
    assert_eq!(reviews[0]["reversible"], true);
    // The row must own every field the panel validates before it renders.
    assert!(reviews[0]["snapshotId"]
        .as_str()
        .is_some_and(|id| !id.is_empty()));
    assert_eq!(reviews[0]["messageId"], "call-1");
    assert!(reviews[0]["hunks"]
        .as_array()
        .is_some_and(|h| !h.is_empty()));
}

#[tokio::test]
async fn a_quiet_command_carries_none() {
    let fixture = Fixture::new().await;
    let result = fixture.bash("call-2", WRITE_NOTHING).await;

    assert_eq!(result["ok"], true);
    assert!(
        result["content"]["reviews"].is_null(),
        "a command that wrote nothing must not invent a change: {result}"
    );
}

#[tokio::test]
async fn a_failed_command_still_reports_writes() {
    let fixture = Fixture::new().await;
    #[cfg(windows)]
    let command = "Add-Content -Path notes.md -Value 'five'; exit 7";
    #[cfg(not(windows))]
    let command = "printf 'five\\n' >> notes.md; exit 7";

    let result = fixture.bash("call-3", command).await;

    // The command failed, but it still wrote the file. Reporting that is the
    // difference between an honest record and a tidy one.
    let reviews = result["content"]["reviews"].as_array().unwrap_or_else(|| {
        panic!("a failed command still reports what it wrote: {result}")
    });
    assert_eq!(reviews.len(), 1);
    assert_eq!(reviews[0]["path"], "notes.md");
}

import { useCallback, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { GitHistoryEntry, GitHistoryState } from "@xueer/shared";
import { api } from "../../../lib/api";

/** Badge and panel share one refresh signal after a restore, without polling lag. */
export const GIT_CHANGED_EVENT = "xueer:git-changed";

const HISTORY_LIMIT = 20;

/**
 * Git reports timestamps in whole seconds. Keep the conversion here, away from
 * the markup, so every row uses the same wording and the labels stay localized.
 */
export function formatRelativeTime(
  timestamp: number,
  nowMs: number,
  t: TFunction,
): string {
  const elapsed = Math.max(0, Math.floor(nowMs / 1000) - timestamp);
  if (elapsed < 60) return t("chat.gitHistory.timeJustNow");
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) return t("chat.gitHistory.timeMinutesAgo", { value: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("chat.gitHistory.timeHoursAgo", { value: hours });
  return t("chat.gitHistory.timeDaysAgo", { value: Math.floor(hours / 24) });
}

type LoadState = "idle" | "loading" | "ready" | "error";

export type GitHistoryPanelProps = {
  open: boolean;
  projectPath: string | undefined;
  /** The host tool runs under a session; the panel only forwards its id. */
  sessionId?: string;
  onClose: () => void;
};

/**
 * A plain-language view of the project's saved versions. It never prints a
 * command, a branch name the user did not choose, or any other git plumbing —
 * only "version", "restore", and the message attached to each version.
 */
export function GitHistoryPanel({
  open,
  projectPath,
  sessionId,
  onClose,
}: GitHistoryPanelProps) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<GitHistoryEntry[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [pendingVersion, setPendingVersion] = useState<GitHistoryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectPath) return;
    setLoadState("loading");
    try {
      const result: GitHistoryState = await api.gitHistory(projectPath, HISTORY_LIMIT);
      setEntries(result.entries ?? []);
      setLoadState("ready");
    } catch {
      // Never invent versions when the host cannot answer.
      setEntries([]);
      setLoadState("error");
    }
  }, [projectPath]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  if (!open) return null;

  const askToRestore = (entry: GitHistoryEntry): void => {
    setNotice(null);
    setPendingVersion(entry);
  };

  /** Only reached from the explicit confirmation button. */
  const restore = async (): Promise<void> => {
    const target = pendingVersion;
    if (!target || !projectPath || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.gitRollback(projectPath, target.hash, sessionId);
      setPendingVersion(null);
      await load();
      window.dispatchEvent(new Event(GIT_CHANGED_EVENT));
      setNotice(t("chat.gitHistory.rollbackSuccess"));
    } catch {
      setNotice(t("chat.gitHistory.rollbackError"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="composer-git-history" aria-label={t("chat.gitHistory.title")}>
      <header className="composer-git-history-head">
        <span className="composer-git-history-title">{t("chat.gitHistory.title")}</span>
        <button
          type="button"
          className="composer-git-history-close"
          onClick={onClose}
          aria-label={t("chat.gitHistory.close")}
        >
          ×
        </button>
      </header>

      {notice ? (
        <p className="composer-git-history-notice" role="status">
          {notice}
        </p>
      ) : null}

      {loadState === "loading" ? (
        <p className="composer-git-history-state">{t("chat.gitHistory.loading")}</p>
      ) : null}
      {loadState === "error" ? (
        <p className="composer-git-history-state">{t("chat.gitHistory.error")}</p>
      ) : null}
      {loadState === "ready" && entries.length === 0 ? (
        <p className="composer-git-history-state">{t("chat.gitHistory.empty")}</p>
      ) : null}

      {entries.length > 0 ? (
        <ul className="composer-git-history-list">
          {entries.map((entry) => (
            <li className="composer-git-history-row" key={entry.hash}>
              <div className="composer-git-history-info">
                <span className="composer-git-history-subject">
                  {entry.subject || t("chat.gitHistory.untitled")}
                </span>
                <span className="composer-git-history-meta">
                  <code className="composer-git-history-hash">{entry.shortHash}</code>
                  <span>{entry.author}</span>
                  <span>{formatRelativeTime(entry.timestamp, Date.now(), t)}</span>
                </span>
              </div>
              <button
                type="button"
                className="composer-git-history-restore"
                onClick={() => askToRestore(entry)}
              >
                {t("chat.gitHistory.rollback")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {pendingVersion ? (
        <div className="composer-git-history-confirm" role="alertdialog" aria-modal="true">
          <p className="composer-git-history-confirm-title">
            {t("chat.gitHistory.confirmTitle")}
          </p>
          <p className="composer-git-history-confirm-body">
            {t("chat.gitHistory.confirmBody")}
          </p>
          <div className="composer-git-history-actions">
            <button
              type="button"
              className="composer-git-history-cancel"
              onClick={() => setPendingVersion(null)}
              disabled={busy}
            >
              {t("chat.gitHistory.cancel")}
            </button>
            <button
              type="button"
              className="composer-git-history-ok"
              onClick={() => void restore()}
              disabled={busy}
            >
              {busy ? t("chat.gitHistory.rollingBack") : t("chat.gitHistory.confirm")}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

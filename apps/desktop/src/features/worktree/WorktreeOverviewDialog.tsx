import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorktreeOverview } from "@xueer/shared";
import { api } from "../../lib/api";
import { Button } from "../../components/ui";
import { WorktreeDialogFrame } from "./WorktreeDialogFrame";

type ViewState = {
  loading: boolean;
  error: boolean;
  data: WorktreeOverview | null;
};

/**
 * Every checkout of the project, read on open.
 *
 * The isolated-session machinery could already create worktrees, merge them
 * and delete them, but nothing listed them: a project carrying several
 * checkouts looked exactly like one carrying a single one. This dialog answers
 * that question only - it is read-only, and it reads once per open rather than
 * polling, so leaving it closed costs nothing.
 */
export function WorktreeOverviewDialog({
  projectPath,
  projectName,
  onClose,
}: {
  projectPath: string;
  projectName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<ViewState>({
    loading: true,
    error: false,
    data: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setState({ loading: true, error: false, data: null });
    api
      .listWorktrees(projectPath)
      .then((data) => {
        if (active) setState({ loading: false, error: false, data });
      })
      .catch(() => {
        if (active) setState({ loading: false, error: true, data: null });
      });
    return () => {
      active = false;
    };
  }, [projectPath, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const rows = state.data?.worktrees ?? [];

  return (
    <WorktreeDialogFrame
      id="worktree-overview"
      title={t("worktree.overviewTitle", { name: projectName })}
      subtitle={t("worktree.overviewSubtitle", { count: rows.length })}
      onClose={onClose}
      actions={
        <>
          <Button variant="ghost" onClick={retry}>
            {t("worktree.overviewRetry")}
          </Button>
          <Button onClick={onClose}>{t("worktree.overviewClose")}</Button>
        </>
      }
    >
      {state.loading ? (
        <div className="worktree-overview-note" role="status">
          {t("worktree.overviewLoading")}
        </div>
      ) : null}
      {state.error ? (
        <div className="worktree-overview-note" role="alert">
          {t("worktree.overviewError")}
        </div>
      ) : null}
      {!state.loading && !state.error && rows.length === 0 ? (
        <div className="worktree-overview-note">{t("worktree.overviewEmpty")}</div>
      ) : null}
      {rows.length > 0 ? (
        <ul className="worktree-overview-list">
          {rows.map((entry) => (
            <li
              key={entry.path}
              className="worktree-overview-row"
              data-state={entry.missing ? "missing" : entry.isProjectRoot ? "root" : "session"}
            >
              <span className="worktree-overview-mark" aria-hidden>
                {entry.isProjectRoot ? "●" : "○"}
              </span>
              <span className="worktree-overview-branch">
                {entry.branch ?? t("worktree.overviewDetached")}
              </span>
              <span className="worktree-overview-path" title={entry.path}>
                {entry.path}
              </span>
              <span className="worktree-overview-work">
                {entry.missing
                  ? t("worktree.overviewMissing")
                  : entry.dirtyCount > 0
                    ? t("worktree.overviewDirty", { count: entry.dirtyCount })
                    : t("worktree.overviewClean")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </WorktreeDialogFrame>
  );
}

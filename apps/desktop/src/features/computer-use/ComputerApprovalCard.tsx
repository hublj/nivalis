import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ComputerApprovalRequest } from "@xueer/shared";
import { Button } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { computerUseApi } from "./computer-use-api";
import "../../styles/computer-use.css";

/**
 * One approval card per task for the `confirm` permission mode.
 *
 * The card names the window the agent is about to touch and the instruction
 * it was given. Allow once covers the current Computer call only; the grant
 * ends when that task ends, and the next task asks again. Deny answers the
 * waiting tool call without any grant ever being minted.
 */
export function ComputerApprovalCard() {
  const { t } = useTranslation();
  const enabled = useAppStore((state) => state.settings?.computerUse?.enabled === true);
  const [request, setRequest] = useState<ComputerApprovalRequest | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setRequest(null);
      return;
    }
    return computerUseApi.onApprovalRequest((next) => setRequest(next));
  }, [enabled]);

  const answer = useCallback(
    async (approved: boolean) => {
      if (!request) return;
      setBusy(true);
      try {
        await computerUseApi.approvalRespond(request.requestId, approved).catch(() => undefined);
      } finally {
        setBusy(false);
        setRequest((current) => (current?.requestId === request.requestId ? null : current));
      }
    },
    [request],
  );

  if (!enabled || !request) return null;

  return (
    <div className="computer-use-approval" role="dialog" aria-label={t("computerUse.approvalTitle")}>
      <div className="computer-use-approval-text">
        <strong>{t("computerUse.approvalTitle")}</strong>
        <span>{t("computerUse.approvalBody", { target: request.targetLabel })}</span>
        <span className="computer-use-approval-task">{request.instruction}</span>
      </div>
      <div className="computer-use-approval-actions">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer(true)}>
          {t("computerUse.approvalAllow")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void answer(false)}>
          {t("computerUse.approvalDeny")}
        </Button>
      </div>
    </div>
  );
}
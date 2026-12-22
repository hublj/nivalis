import type { AppSettings } from "@xueer/shared";
import type { TFunction } from "i18next";
import { LiveVoiceSettings } from "./LiveVoiceSettings";
import { ReadAloudSettings } from "./ReadAloudSettings";

export function VoiceSettingsSection({
  t,
  settings,
  saveSettings,
}: {
  t: TFunction;
  settings: AppSettings;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  return (
    <div className="settings-stack voice-settings">
      <ReadAloudSettings t={t} settings={settings} saveSettings={saveSettings} />
      <LiveVoiceSettings t={t} settings={settings} saveSettings={saveSettings} />
    </div>
  );
}
import { useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import {
  BUILTIN_TTS_ENDPOINTS,
  DEFAULT_TTS_SETTINGS,
  EDGE_VOICES,
  TTS_PITCH_RANGE,
  TTS_PROTOCOLS,
  TTS_RATE_RANGE,
  ttsCredentialFields,
  type AppSettings,
  type TtsEndpoint,
  type TtsKeyPresence,
  type TtsProtocol,
  type TtsSettings,
  type TtsVoiceOption,
} from "@xueer/shared";
import { Button, Input, SettingsToggle } from "../../../components/ui";
import { SettingsMenuSelect } from "../../../components/settings/SettingsMenuSelect";
import { SettingsCard, SettingsRow } from "../primitives";
import { api } from "../../../lib/api";
import { playSpeech, stopSpeech } from "../../../lib/tts-player";
import "../../../styles/read-aloud.css";

type SaveSettings = (patch: Partial<AppSettings>) => Promise<void>;

function signedRate(value: number): string {
  return `${value > 0 ? "+" : ""}${value}%`;
}

function signedPitch(value: number): string {
  return `${value > 0 ? "+" : ""}${value} Hz`;
}

function newEndpoint(): TtsEndpoint {
  const suffix = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? String(Date.now()).slice(-8);
  return {
    id: `speech-${suffix.toLowerCase()}`,
    label: "",
    protocol: "openai-speech",
    baseUrl: "",
    voice: "",
    model: "",
    voices: [],
    models: [],
    needsKey: false,
    builtin: false,
  };
}

function EndpointEditor({
  endpoint,
  protocolLabel,
  keyPresence,
  saving,
  onSave,
  onRemove,
  onSaveKey,
  t,
}: {
  endpoint: TtsEndpoint;
  protocolLabel: string;
  keyPresence: string[];
  saving: boolean;
  onSave: (next: TtsEndpoint) => Promise<void>;
  onRemove: () => Promise<void>;
  onSaveKey: (values: Record<string, string>) => Promise<boolean>;
  t: TFunction;
}) {
  const [draft, setDraft] = useState(endpoint);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => {
    setDraft(endpoint);
  }, [endpoint]);

  const fields = ttsCredentialFields(draft.protocol);
  const complete = fields.every((field) => keyPresence.includes(field.key));
  const protocolOptions = useMemo(
    () => TTS_PROTOCOLS.map((protocol) => ({ id: protocol, label: t(`voice.protocols.${protocol}`) })),
    [t],
  );
  const patch = (next: Partial<TtsEndpoint>) => setDraft((current) => ({ ...current, ...next }));

  return (
    <div className="tts-endpoint-card">
      <div className="tts-endpoint-heading">
        <div className="tts-endpoint-title">
          <strong>{draft.label || draft.id}</strong>
          <span className="tts-endpoint-protocol">{protocolLabel}</span>
          {endpoint.needsKey ? (
            <span className={`tts-key-state ${complete ? "is-ready" : "is-missing"}`}>
              {complete ? t("voice.keySaved") : t("voice.keyMissing")}
            </span>
          ) : null}
        </div>
        {endpoint.builtin ? (
          <span className="tts-endpoint-badge">{t("voice.builtinPreset")}</span>
        ) : (
          <>
            {confirmRemove ? (
              <span className="tts-confirm-remove">
                <span>{t("voice.confirmDelete")}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setConfirmRemove(false);
                    void onRemove();
                  }}
                >
                  {t("voice.deletePreset")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                  {t("voice.cancel")}
                </Button>
              </span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(true)}>
                {t("voice.delete")}
              </Button>
            )}
          </>
        )}
      </div>

      <div className="tts-endpoint-grid">
        <label className="tts-field">
          <span>{t("voice.fieldLabel")}</span>
          <Input value={draft.label} onChange={(event) => patch({ label: event.target.value })} />
        </label>
        {endpoint.builtin ? (
          <div className="tts-field">
            <span>{t("voice.protocol")}</span>
            <Input value={protocolLabel} disabled />
          </div>
        ) : (
          <div className="tts-field">
            <span>{t("voice.protocol")}</span>
            <SettingsMenuSelect
              value={draft.protocol}
              options={protocolOptions}
              label={t("voice.protocol")}
              onChange={(id) => patch({ protocol: id as TtsProtocol })}
              fullWidth
            />
          </div>
        )}
        <label className="tts-field tts-field-wide">
          <span>{t("voice.baseUrl")}</span>
          <Input
            value={draft.baseUrl}
            placeholder="https://api.example.com/v1"
            onChange={(event) => patch({ baseUrl: event.target.value })}
          />
        </label>
        <label className="tts-field">
          <span>{t("voice.model")}</span>
          <Input
            value={draft.model}
            list={`tts-models-${draft.id}`}
            placeholder={t("voice.modelPlaceholder")}
            onChange={(event) => patch({ model: event.target.value })}
          />
          <datalist id={`tts-models-${draft.id}`}>
            {draft.models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </label>
        <label className="tts-field">
          <span>{t("voice.voice")}</span>
          <Input
            value={draft.voice}
            list={`tts-voices-${draft.id}`}
            placeholder={t("voice.voicePlaceholder")}
            onChange={(event) => patch({ voice: event.target.value })}
          />
          <datalist id={`tts-voices-${draft.id}`}>
            {draft.voices.map((voice) => (
              <option key={voice} value={voice} />
            ))}
          </datalist>
        </label>
      </div>

      <label className="tts-check">
        <input
          type="checkbox"
          checked={draft.needsKey}
          onChange={(event) => patch({ needsKey: event.target.checked })}
        />
        <span>{t("voice.needsKey")}</span>
      </label>

      {draft.needsKey ? (
        <div className="tts-keys">
          {fields.map((field) => (
            <label key={field.key} className="tts-field">
              <span>{t(`voice.keyFields.${field.key}`, field.label)}</span>
              <Input
                type="password"
                value={keys[field.key] ?? ""}
                placeholder={keyPresence.includes(field.key) ? t("voice.keyPlaceholderSaved") : field.placeholder}
                onChange={(event) => setKeys((current) => ({ ...current, [field.key]: event.target.value }))}
              />
            </label>
          ))}
          <Button
            variant="secondary"
            size="sm"
            disabled={saving || fields.every((field) => !(keys[field.key] ?? "").trim())}
            onClick={() => {
              void onSaveKey(keys).then((saved) => {
                if (saved) setKeys({});
              });
            }}
          >
            {saving ? t("voice.saving") : t("voice.saveKey")}
          </Button>
        </div>
      ) : null}

      <div className="tts-endpoint-actions">
        <Button variant="primary" size="sm" disabled={saving} onClick={() => void onSave(draft)}>
          {saving ? t("voice.saving") : t("voice.saveEndpoint")}
        </Button>
      </div>
    </div>
  );
}

export function ReadAloudSettings({
  t,
  settings,
  saveSettings,
}: {
  t: TFunction;
  settings: AppSettings;
  saveSettings: SaveSettings;
}) {
  const tts: TtsSettings = settings.tts ?? DEFAULT_TTS_SETTINGS;
  const endpoints = settings.ttsEndpoints ?? BUILTIN_TTS_ENDPOINTS;
  const [voices, setVoices] = useState<TtsVoiceOption[]>(EDGE_VOICES);
  const [keyPresence, setKeyPresence] = useState<TtsKeyPresence>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [previewing, setPreviewing] = useState(false);

  const refreshKeys = () => {
    void api.ttsKeyPresence().then(setKeyPresence).catch(() => undefined);
  };
  useEffect(() => {
    let cancelled = false;
    void api.ttsVoices().then((list) => {
      if (!cancelled && Array.isArray(list) && list.length) setVoices(list);
    }).catch(() => undefined);
    refreshKeys();
    return () => {
      cancelled = true;
      stopSpeech();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = async (patch: Partial<TtsSettings>) => {
    setSaving(true);
    setError("");
    try {
      await saveSettings({ tts: { ...tts, ...patch } });
    } catch {
      setError(t("voice.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const changeEndpoints = async (nextEndpoints: TtsEndpoint[], nextTts?: Partial<TtsSettings>) => {
    setSaving(true);
    setError("");
    try {
      await saveSettings({
        ttsEndpoints: nextEndpoints,
        tts: { ...tts, ...(nextTts ?? {}) },
      });
      refreshKeys();
    } catch {
      setError(t("voice.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const addEndpoint = async () => {
    const endpoint = newEndpoint();
    await changeEndpoints([...endpoints, endpoint], { engine: "endpoint", endpointId: endpoint.id });
  };

  const saveEndpoint = async (next: TtsEndpoint) => {
    const clean = { ...next, label: next.label.trim(), baseUrl: next.baseUrl.trim(), voice: next.voice.trim(), model: next.model.trim() };
    await changeEndpoints(endpoints.map((entry) => (entry.id === clean.id ? clean : entry)));
  };

  const removeEndpoint = async (id: string) => {
    const nextEndpoints = endpoints.filter((entry) => entry.id !== id);
    const nextEndpointId = tts.endpointId === id ? (nextEndpoints[0]?.id ?? "") : tts.endpointId;
    const nextEngine = tts.endpointId === id && !nextEndpointId ? "edge" : tts.engine;
    await changeEndpoints(nextEndpoints, { endpointId: nextEndpointId, engine: nextEngine });
  };

  const saveKey = async (endpointId: string, values: Record<string, string>): Promise<boolean> => {
    setSaving(true);
    setError("");
    try {
      await api.ttsSetKey({ endpointId, values });
      refreshKeys();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("voice.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const preview = async () => {
    if (previewing) {
      stopSpeech();
      setPreviewing(false);
      return;
    }
    setError("");
    setPreviewing(true);
    try {
      const result = await api.ttsSpeak(t("voice.previewText"));
      await playSpeech(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("voice.speakFailed"));
    } finally {
      setPreviewing(false);
    }
  };

  const engineValue = tts.engine === "edge" ? "edge" : tts.endpointId || "edge";
  const engineOptions = [
    { id: "edge", label: t("voice.engineBuiltin") },
    ...endpoints.map((endpoint) => ({
      id: endpoint.id,
      label: `${endpoint.label || endpoint.id}${endpoint.builtin ? "" : ` · ${t("voice.customTag")}`}`,
    })),
  ];
  const activeEndpointId = tts.engine === "endpoint" ? tts.endpointId : "";
  const activeEndpoint = endpoints.find((entry) => entry.id === activeEndpointId);
  const voiceOptions = voices.some((voice) => voice.id === tts.edgeVoice)
    ? voices
    : [{ id: tts.edgeVoice, label: tts.edgeVoice, locale: "zh-CN" }, ...voices];

  return (
    <SettingsCard
      title={t("voice.title")}
      caption={t("voice.description")}
    >
      <SettingsRow
        title={t("voice.autoRead.label")}
        description={t("voice.autoRead.description")}
      >
        <SettingsToggle
          checked={tts.autoRead}
          label={t("voice.autoRead.label")}
          busy={saving}
          onChange={() => void update({ autoRead: !tts.autoRead })}
        />
      </SettingsRow>

      <SettingsRow title={t("voice.voiceLabel")} description={t("voice.voiceDescription")}>
        <SettingsMenuSelect
          value={tts.edgeVoice}
          options={voiceOptions.map((voice) => ({ id: voice.id, label: `${voice.label} · ${voice.locale}` }))}
          label={t("voice.voiceLabel")}
          onChange={(id) => void update({ edgeVoice: id })}
        />
      </SettingsRow>

      <SettingsRow title={t("voice.rate")} description={t("voice.rateDescription")}>
        <div className="tts-slider">
          <input
            type="range"
            min={TTS_RATE_RANGE.min}
            max={TTS_RATE_RANGE.max}
            step={5}
            value={tts.rate}
            aria-label={t("voice.rate")}
            onChange={(event) => void update({ rate: Number(event.target.value) })}
          />
          <span>{signedRate(tts.rate)}</span>
        </div>
      </SettingsRow>

      <SettingsRow title={t("voice.pitch")} description={t("voice.pitchDescription")}>
        <div className="tts-slider">
          <input
            type="range"
            min={TTS_PITCH_RANGE.min}
            max={TTS_PITCH_RANGE.max}
            step={5}
            value={tts.pitch}
            aria-label={t("voice.pitch")}
            onChange={(event) => void update({ pitch: Number(event.target.value) })}
          />
          <span>{signedPitch(tts.pitch)}</span>
        </div>
      </SettingsRow>

      <SettingsRow title={t("voice.engine")} description={t("voice.engineDescription")}>
        <SettingsMenuSelect
          value={engineValue}
          options={engineOptions}
          label={t("voice.engine")}
          onChange={(id) => {
            if (id === "edge") void update({ engine: "edge" });
            else void update({ engine: "endpoint", endpointId: id });
          }}
        />
      </SettingsRow>

      <div className="tts-endpoints">
        {tts.engine === "endpoint" && activeEndpoint ? (
          <EndpointEditor
            key={activeEndpoint.id}
            endpoint={activeEndpoint}
            protocolLabel={t(`voice.protocols.${activeEndpoint.protocol}`)}
            keyPresence={keyPresence[activeEndpoint.id] ?? []}
            saving={saving}
            onSave={saveEndpoint}
            onRemove={() => removeEndpoint(activeEndpoint.id)}
            onSaveKey={(values) => saveKey(activeEndpoint.id, values)}
            t={t}
          />
        ) : tts.engine === "edge" ? (
          <p className="tts-engine-note">{t("voice.builtinNote")}</p>
        ) : null}
        <div className="tts-endpoints-actions">
          <Button variant="secondary" size="sm" disabled={saving} onClick={() => void addEndpoint()}>
            {t("voice.addEndpoint")}
          </Button>
        </div>
      </div>

      {error ? <p className="tts-error" role="alert">{error}</p> : null}
      <div className="tts-preview-row">
        <Button variant="secondary" disabled={saving} onClick={() => void preview()}>
          {previewing ? t("voice.stopPreview") : t("voice.preview")}
        </Button>
      </div>
    </SettingsCard>
  );
}
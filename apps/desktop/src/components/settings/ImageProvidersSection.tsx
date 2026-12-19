import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  IMAGE_PROVIDER_PRESETS,
  IMAGE_PROVIDER_PROTOCOLS,
  imageProvidersFromSettings,
  type AppSettings,
  type ImageProvider,
  type ImageProviderPreset,
  type ImageProviderProtocol,
} from "@xueer/shared";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { Button, Field, Input, OverlayBackdrop, portalOverlay } from "../ui";
import { SettingsMenuSelect } from "./SettingsMenuSelect";

const CUSTOM_PRESET_KEY = "custom";

const PROTOCOL_LABEL_KEYS: Record<ImageProviderProtocol, string> = {
  "openai-images": "settings.imageProviderProtocolOpenAI",
  "openai-images-json": "settings.imageProviderProtocolOpenAIJson",
  "siliconflow-images": "settings.imageProviderProtocolSiliconFlow",
};

function protocolLabel(t: (key: string) => string, protocol: ImageProviderProtocol): string {
  return t(PROTOCOL_LABEL_KEYS[protocol]);
}

type EditorState = { mode: "add" } | { mode: "edit"; provider: ImageProvider };

/**
 * Settings section for standalone image providers: a row owns its base URL,
 * wire protocol and model list, and keeps its API key in the host SecretStore.
 * The image-model row above picks from every (provider, model) pair listed here.
 */
export function ImageProvidersSection({ settings }: { settings: AppSettings }) {
  const { t } = useTranslation();
  const providers = useMemo(
    () => imageProvidersFromSettings(settings.imageProviders),
    [settings.imageProviders],
  );
  const activeBinding = settings.imageGeneration ?? null;
  const showToast = useAppStore((state) => state.showToast);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [hasSecrets, setHasSecrets] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ids = providers.map((provider) => provider.id);
    if (ids.length === 0) {
      setHasSecrets({});
      return;
    }
    api.imageProviderSecretStatus(ids)
      .then((status) => {
        if (!cancelled) setHasSecrets(status);
      })
      .catch(() => {
        // A status read failure only hides the "key stored" hint; rows still save.
      });
    return () => {
      cancelled = true;
    };
  }, [providers]);

  const persist = async (next: AppSettings) => {
    await api.setSettings(next);
    useAppStore.setState({ settings: next });
  };

  const removeProvider = async (provider: ImageProvider) => {
    if (busyId) return;
    setBusyId(provider.id);
    try {
      const next: AppSettings = {
        ...settings,
        imageProviders: providers.filter((entry) => entry.id !== provider.id),
        ...(activeBinding?.providerId === provider.id ? { imageGeneration: null } : {}),
      };
      await persist(next);
      await api.setImageProviderSecret({ id: provider.id, secretValue: "" }).catch(() => {
        // The secret is unusable without its provider row; a failed cleanup is harmless.
      });
      showToast(t("settings.imageProviderRemoved"), { variant: "success" });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const saveProvider = async (saved: ImageProvider, apiKey: string) => {
    const nextProviders = [...providers.filter((entry) => entry.id !== saved.id), saved];
    const binding = settings.imageGeneration ?? null;
    const bindingOnSaved = binding?.providerId === saved.id;
    const bindingStillValid = bindingOnSaved && saved.models.includes(binding.modelId);
    let next: AppSettings = { ...settings, imageProviders: nextProviders };
    if (!binding || (bindingOnSaved && !bindingStillValid)) {
      next = { ...next, imageGeneration: { providerId: saved.id, modelId: saved.models[0] } };
    }
    if (apiKey.trim()) {
      await api.setImageProviderSecret({ id: saved.id, secretValue: apiKey.trim() });
    }
    await persist(next);
    setHasSecrets((previous) => ({
      ...previous,
      [saved.id]: previous[saved.id] === true || apiKey.trim().length > 0,
    }));
    showToast(t("settings.imageProviderSaved"), { variant: "success" });
    setEditor(null);
  };

  return (
    <section className="settings-card-block">
      <div className="model-config-section-head">
        <div className="settings-card-heading-line">
          <h3 className="settings-card-heading">{t("settings.imageProvidersTitle")}</h3>
          {providers.length > 0 ? (
            <span className="provider-section-count">{providers.length}</span>
          ) : null}
        </div>
        <div className="provider-section-head-actions">
          <Button variant="primary" onClick={() => setEditor({ mode: "add" })}>
            <span className="model-config-btn-inner">
              <span>+</span>
              <span>{t("settings.imageProviderAdd")}</span>
            </span>
          </Button>
        </div>
      </div>
      <div className="settings-panel model-provider-panel">
        {providers.length === 0 ? (
          <div className="model-provider-empty">
            <div className="model-provider-empty-title">{t("settings.imageProviderEmpty")}</div>
            <div className="model-provider-empty-desc">
              {t("settings.imageProviderEmptyDesc")}
            </div>
          </div>
        ) : (
          <div className="image-provider-list">
            {providers.map((provider) => {
              const isDefault = activeBinding?.providerId === provider.id;
              return (
                <div className="settings-row image-provider-row" key={provider.id}>
                  <div className="settings-row-copy">
                    <div className="settings-row-title">
                      <span>{provider.name}</span>
                      {isDefault ? (
                        <span className="provider-section-count">
                          {t("settings.imageProviderDefaultBadge")}
                        </span>
                      ) : null}
                    </div>
                    <div className="settings-row-detail font-mono">{provider.baseUrl}</div>
                    <div className="settings-row-detail">
                      <span>{protocolLabel(t, provider.protocol)}</span>
                      <span> · {provider.models.join(", ")}</span>
                      {hasSecrets[provider.id] ? (
                        <span> · {t("settings.imageProviderKeyStored")}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="provider-section-head-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId === provider.id}
                      onClick={() => setEditor({ mode: "edit", provider })}
                    >
                      {t("settings.imageProviderEdit")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId === provider.id}
                      onClick={() => void removeProvider(provider)}
                    >
                      {t("settings.imageProviderDelete")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {editor ? (
        <ImageProviderDialog
          key={editor.mode === "edit" ? editor.provider.id : "add"}
          provider={editor.mode === "edit" ? editor.provider : null}
          hasSavedKey={editor.mode === "edit" && hasSecrets[editor.provider.id] === true}
          onClose={() => setEditor(null)}
          onSave={saveProvider}
        />
      ) : null}
    </section>
  );
}

function ImageProviderDialog({
  provider,
  hasSavedKey,
  onClose,
  onSave,
}: {
  provider: ImageProvider | null;
  hasSavedKey: boolean;
  onClose: () => void;
  onSave: (provider: ImageProvider, apiKey: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const editing = provider !== null;
  const [presetKey, setPresetKey] = useState<string | null>(
    editing ? provider.presetKey ?? CUSTOM_PRESET_KEY : null,
  );
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [protocol, setProtocol] = useState<ImageProviderProtocol>(
    provider?.protocol ?? "openai-images",
  );
  const [models, setModels] = useState<string[]>(provider?.models ?? []);
  const [apiKey, setApiKey] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetched, setFetched] = useState<string[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const choosePreset = (preset: ImageProviderPreset | null) => {
    if (preset) {
      setPresetKey(preset.key);
      setName(preset.name);
      setBaseUrl(preset.baseUrl);
      setProtocol(preset.protocol);
      setModels((current) => [...new Set([...current, ...preset.suggestedModels])]);
    } else {
      setPresetKey(CUSTOM_PRESET_KEY);
      setName("");
      setBaseUrl("");
      setProtocol("openai-images");
      setModels([]);
    }
    setFetched([]);
    setFetchError(null);
  };

  const addModel = (value: string) => {
    const id = value.trim();
    if (!id) return;
    setModels((current) =>
      current.some((entry) => entry.toLowerCase() === id.toLowerCase()) ? current : [...current, id],
    );
  };

  const fetchModels = async () => {
    if (fetching) return;
    setFetching(true);
    setFetchError(null);
    try {
      const result = await api.fetchImageProviderModels({
        ...(editing && provider ? { providerId: provider.id } : {}),
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (result.error || result.models.length === 0) {
        setFetched([]);
        setFetchError(
          result.error === "empty" || !result.error
            ? t("settings.imageProviderFetchEmpty")
            : `${t("settings.imageProviderFetchFailed")} (${result.error})`,
        );
      } else {
        setFetched(result.models);
      }
    } catch (error) {
      setFetched([]);
      setFetchError(error instanceof Error ? error.message : String(error));
    } finally {
      setFetching(false);
    }
  };

  const canSave = !saving && !!name.trim() && !!baseUrl.trim() && models.length > 0;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const saved: ImageProvider = {
      id: provider?.id ?? `img-${crypto.randomUUID()}`,
      name: name.trim(),
      ...(presetKey && presetKey !== CUSTOM_PRESET_KEY ? { presetKey } : {}),
      protocol,
      baseUrl: baseUrl.trim(),
      models,
    };
    try {
      await onSave(saved, apiKey);
    } catch {
      // The section reports the failure as a toast; keep the dialog open so
      // the draft is not lost.
    } finally {
      setSaving(false);
    }
  };

  const protocolOptions = IMAGE_PROVIDER_PROTOCOLS.map((entry) => ({
    id: entry,
    label: protocolLabel(t, entry),
  }));

  return portalOverlay(
    <OverlayBackdrop
      className="overlay provider-setup-overlay"
      role="presentation"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="dialog provider-setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="image-provider-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="provider-setup-head">
          <h3 id="image-provider-dialog-title" className="provider-setup-title">
            {editing ? t("settings.imageProviderEditTitle") : t("settings.imageProviderAddTitle")}
          </h3>
          <div className="provider-setup-head-actions">
            <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
              {t("settings.cancel")}
            </Button>
            {presetKey !== null ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!canSave}
                onClick={() => void save()}
              >
                {saving ? t("settings.saving") : t("settings.imageProviderSave")}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="provider-setup-body">
          {presetKey === null ? (
            <div className="image-provider-presets">
              <div className="settings-row-detail">{t("settings.imageProviderChoosePreset")}</div>
              <div className="image-provider-preset-grid">
                {IMAGE_PROVIDER_PRESETS.map((preset) => (
                  <Button
                    key={preset.key}
                    variant="ghost"
                    onClick={() => choosePreset(preset)}
                  >
                    {preset.name}
                  </Button>
                ))}
                <Button variant="ghost" onClick={() => choosePreset(null)}>
                  {t("settings.imageProviderCustom")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {!editing ? (
                <div className="settings-row-detail">
                  <Button variant="ghost" size="sm" onClick={() => setPresetKey(null)}>
                    {t("settings.imageProviderChangePreset")}
                  </Button>
                </div>
              ) : null}
              <Field label={t("settings.imageProviderName")}>
                <Input
                  value={name}
                  placeholder={t("settings.imageProviderNamePlaceholder")}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label={t("settings.imageProviderBaseUrl")}>
                <Input
                  value={baseUrl}
                  placeholder={t("settings.imageProviderBaseUrlPlaceholder")}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </Field>
              <Field label={t("settings.imageProviderApiKey")}>
                <Input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  placeholder={
                    hasSavedKey
                      ? t("settings.imageProviderApiKeySaved")
                      : t("settings.imageProviderApiKeyPlaceholder")
                  }
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </Field>
              <Field label={t("settings.imageProviderProtocol")}>
                <SettingsMenuSelect
                  className="settings-model-select"
                  label={t("settings.imageProviderProtocol")}
                  value={protocol}
                  options={protocolOptions}
                  busy={saving}
                  onChange={(id) => {
                    const next = IMAGE_PROVIDER_PROTOCOLS.find((entry) => entry === id);
                    if (next) setProtocol(next);
                  }}
                />
              </Field>
              <Field label={t("settings.imageProviderModels")}>
                <div className="settings-row-detail">
                  {models.length === 0
                    ? t("settings.imageProviderNoModels")
                    : models.map((modelId) => (
                      <span className="image-provider-model-tag" key={modelId}>
                        <span className="font-mono">{modelId}</span>
                        <button
                          type="button"
                          aria-label={t("settings.imageProviderRemoveModel", { model: modelId })}
                          onClick={() => setModels((current) => current.filter((entry) => entry !== modelId))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                </div>
                <div className="image-provider-model-add">
                  <Input
                    value={modelDraft}
                    placeholder={t("settings.imageProviderModelPlaceholder")}
                    onChange={(event) => setModelDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      addModel(modelDraft);
                      setModelDraft("");
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!modelDraft.trim()}
                    onClick={() => {
                      addModel(modelDraft);
                      setModelDraft("");
                    }}
                  >
                    {t("settings.imageProviderAddModel")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={fetching || !baseUrl.trim()}
                    onClick={() => void fetchModels()}
                  >
                    {fetching
                      ? t("settings.imageProviderFetchingModels")
                      : t("settings.imageProviderFetchModels")}
                  </Button>
                </div>
                {fetchError ? (
                  <div className="settings-row-detail" role="alert">{fetchError}</div>
                ) : null}
                {fetched.length > 0 ? (
                  <div className="image-provider-model-suggestions">
                    <div className="settings-row-detail">
                      {t("settings.imageProviderSuggestions")}
                    </div>
                    <div className="settings-row-detail">
                      {fetched.slice(0, 60).map((modelId) => (
                        <button
                          type="button"
                          className="image-provider-model-tag"
                          key={modelId}
                          disabled={models.some(
                            (entry) => entry.toLowerCase() === modelId.toLowerCase(),
                          )}
                          onClick={() => addModel(modelId)}
                        >
                          <span className="font-mono">{modelId}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </Field>
            </>
          )}
        </div>
      </div>
    </OverlayBackdrop>,
  );
}
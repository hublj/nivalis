import {
  IPC,
  MAX_IMAGE_PROVIDERS,
  imageProviderSecretRef,
  imageProvidersFromSettings,
  type AppSettings,
} from "@xueer/shared";
import type { HostProcess } from "../host-process";
import { fetchImageProviderModels } from "../services/image-provider-models";
import type { IpcRegistrar } from "./types";

const IMAGE_PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Renderer-facing operations for standalone image providers. Non-secret
 * provider rows travel through settings; the API key is written to and read
 * from the host SecretStore here so it never sits in renderer settings state.
 */
export function registerImageProviderIpc(deps: {
  registrar: IpcRegistrar;
  getHost: () => HostProcess | null;
  fetchImpl?: typeof fetch;
}): void {
  const { registrar, getHost } = deps;

  registrar.handle(IPC.invoke.imageProvidersFetchModels, async (input: unknown) => {
    const host = getHost();
    if (!host) throw new Error("host unavailable");
    const request = input && typeof input === "object" && !Array.isArray(input)
      ? input as { providerId?: unknown; baseUrl?: unknown; apiKey?: unknown }
      : {};
    const providerId = typeof request.providerId === "string" ? request.providerId.trim() : "";
    let baseUrl = typeof request.baseUrl === "string" ? request.baseUrl.trim() : "";
    let apiKey = typeof request.apiKey === "string" ? request.apiKey.trim() : "";
    if (providerId && IMAGE_PROVIDER_ID_PATTERN.test(providerId)) {
      if (!baseUrl) {
        const settings = await host.call<AppSettings>("settings.get");
        const saved = imageProvidersFromSettings(settings.imageProviders)
          .find((provider) => provider.id === providerId);
        if (saved) baseUrl = saved.baseUrl;
      }
      if (!apiKey) {
        const { value } = await host.call<{ value?: string }>("secrets.getForRuntime", {
          secretRef: imageProviderSecretRef(providerId),
        });
        apiKey = value?.trim() ?? "";
      }
    }
    if (!baseUrl) return { models: [], error: "invalid_base_url" };
    return fetchImageProviderModels({ baseUrl, apiKey, fetchImpl: deps.fetchImpl });
  });

  registrar.handle(IPC.invoke.imageProvidersSetSecret, async (input: unknown) => {
    const host = getHost();
    if (!host) throw new Error("host unavailable");
    const request = input && typeof input === "object" && !Array.isArray(input)
      ? input as { id?: unknown; secretValue?: unknown }
      : {};
    const id = typeof request.id === "string" ? request.id.trim() : "";
    if (!IMAGE_PROVIDER_ID_PATTERN.test(id)) throw new Error("image provider id is invalid");
    const secretRef = imageProviderSecretRef(id);
    const value = typeof request.secretValue === "string" ? request.secretValue.trim() : "";
    if (value) await host.call("secrets.set", { secretRef, value });
    else await host.call("secrets.delete", { secretRef });
    const status = await host.call<{ has?: boolean }>("secrets.has", { secretRef });
    return { hasSecret: status?.has === true };
  });

  registrar.handle(IPC.invoke.imageProvidersSecretStatus, async (input: unknown) => {
    const host = getHost();
    if (!host) throw new Error("host unavailable");
    const rawIds = input && typeof input === "object" && !Array.isArray(input) &&
      Array.isArray((input as { ids?: unknown }).ids)
      ? (input as { ids: unknown[] }).ids
      : [];
    const hasSecrets: Record<string, boolean> = {};
    for (const raw of rawIds.slice(0, MAX_IMAGE_PROVIDERS * 2)) {
      if (typeof raw !== "string" || !IMAGE_PROVIDER_ID_PATTERN.test(raw)) continue;
      const status = await host.call<{ has?: boolean }>("secrets.has", {
        secretRef: imageProviderSecretRef(raw),
      });
      hasSecrets[raw] = status?.has === true;
    }
    return { hasSecrets };
  });
}
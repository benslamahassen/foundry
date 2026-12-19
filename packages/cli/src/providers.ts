import {
  BUILTIN_PROVIDERS,
  FoundryError,
  MockProvider,
  builtinProvider,
  createProvider,
  firstEnv,
  type LlmProvider,
  type ProviderPreset,
} from '@foundry/core';
import type { CustomProvider, FoundryFileConfig } from './configfile.js';

export interface ResolvedProvider {
  id: string;
  provider: LlmProvider;
  keyEnv: string | null;
  ready: boolean;
}

export function listProviders(
  file: FoundryFileConfig,
  env: Record<string, string | undefined>,
): { id: string; label: string; ready: boolean; detail: string }[] {
  const rows = BUILTIN_PROVIDERS.map((preset) => describePreset(preset, env));
  for (const custom of file.providers) {
    if (rows.some((row) => row.id === custom.id)) continue;
    rows.push(describeCustom(custom, env));
  }
  return rows;
}

export function resolveCliProvider(input: {
  requested?: string;
  specProvider?: string;
  file: FoundryFileConfig;
  env: Record<string, string | undefined>;
  model?: string;
  baseUrl?: string;
  forceMock?: boolean;
}): ResolvedProvider {
  const id = input.forceMock
    ? 'mock'
    : (input.requested ??
      input.specProvider ??
      input.file.provider ??
      (input.env.FOUNDRY_PROVIDER ? input.env.FOUNDRY_PROVIDER : 'mock'));
  if (id === 'mock') return { id, provider: new MockProvider(), keyEnv: null, ready: true };
  const custom = input.file.providers.find((entry) => entry.id === id);
  const preset = custom ? customToPreset(custom) : builtinProvider(id);
  if (!preset) {
    throw new FoundryError(
      `unknown provider "${id}". Run foundry providers, or add it to foundry.config.json.`,
      'usage',
    );
  }
  const apiKey = firstEnv(input.env, preset.apiKeyEnv) ?? '';
  if (!apiKey && !preset.apiKeyOptional) {
    throw new FoundryError(
      `${preset.apiKeyEnv[0] ?? 'FOUNDRY_API_KEY'} is not set`,
      'missing_api_key',
    );
  }
  const model =
    input.model ??
    input.file.model ??
    firstEnv(input.env, preset.modelEnv) ??
    (id === 'openai' ? input.env.OPENAI_MODEL : undefined) ??
    preset.model;
  const baseUrl =
    input.baseUrl ??
    input.env.FOUNDRY_BASE_URL ??
    (id === 'openai' ? input.env.OPENAI_BASE_URL : undefined) ??
    (id === 'anthropic' ? input.env.ANTHROPIC_BASE_URL : undefined) ??
    preset.baseUrl;
  if (preset.kind === 'openai') {
    if (!baseUrl) throw new FoundryError(`provider ${id} has no base URL`, 'usage');
    return {
      id,
      keyEnv: preset.apiKeyEnv[0] ?? null,
      ready: true,
      provider: createProvider({
        kind: 'openai',
        id,
        apiKey,
        model,
        baseUrl,
        allowLoopback: true,
        apiKeyOptional: preset.apiKeyOptional === true,
      }),
    };
  }
  return {
    id,
    keyEnv: preset.apiKeyEnv[0] ?? null,
    ready: true,
    provider: createProvider({
      kind: 'anthropic',
      id,
      apiKey,
      model,
      ...(baseUrl ? { baseUrl } : {}),
    }),
  };
}

function customToPreset(custom: CustomProvider): ProviderPreset {
  return {
    id: custom.id,
    label: custom.id,
    kind: custom.kind,
    ...(custom.baseUrl ? { baseUrl: custom.baseUrl } : {}),
    apiKeyEnv: custom.apiKeyEnv,
    ...(custom.apiKeyOptional ? { apiKeyOptional: true } : {}),
    ...(custom.allowLoopback ? { allowLoopback: true } : {}),
    model: custom.model,
  };
}

function describePreset(
  preset: ProviderPreset,
  env: Record<string, string | undefined>,
): { id: string; label: string; ready: boolean; detail: string } {
  if (preset.kind === 'mock')
    return { id: preset.id, label: preset.label, ready: true, detail: 'no key' };
  const key = firstEnv(env, preset.apiKeyEnv);
  const ready = Boolean(key) || preset.apiKeyOptional === true;
  return {
    id: preset.id,
    label: preset.label,
    ready,
    detail: ready
      ? preset.apiKeyOptional && !key
        ? 'local, key optional'
        : `${preset.apiKeyEnv[0]} set`
      : `${preset.apiKeyEnv[0]} missing`,
  };
}

function describeCustom(
  custom: CustomProvider,
  env: Record<string, string | undefined>,
): { id: string; label: string; ready: boolean; detail: string } {
  return describePreset(customToPreset(custom), env);
}

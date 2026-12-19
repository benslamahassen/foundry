import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  FoundryError,
  assertProviderId,
  assertProviderBaseUrl,
  type ProviderKind,
} from '@foundry/core';

export interface CustomProvider {
  id: string;
  kind: ProviderKind;
  baseUrl?: string;
  apiKeyEnv: string[];
  apiKeyOptional?: boolean;
  allowLoopback?: boolean;
  model: string;
}

export interface FoundryFileConfig {
  provider?: string;
  model?: string;
  repairs?: number;
  providers: CustomProvider[];
}

const EMPTY: FoundryFileConfig = { providers: [] };

export async function loadFileConfig(cwd: string): Promise<FoundryFileConfig> {
  for (const rel of ['foundry.config.json', path.join('.foundry', 'config.json')]) {
    const file = path.resolve(cwd, rel);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (isEnoent(error)) continue;
      throw error;
    }
    return parseFileConfig(text, rel);
  }
  return EMPTY;
}

export function parseFileConfig(text: string, label: string): FoundryFileConfig {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new FoundryError(`${label} is not valid JSON`, 'bad_config');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundryError(`${label} must be a JSON object`, 'bad_config');
  }
  const body = value as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!['provider', 'model', 'repairs', 'providers'].includes(key)) {
      throw new FoundryError(`${label} has unknown key "${key}"`, 'bad_config');
    }
  }
  const config: FoundryFileConfig = { providers: [] };
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string')
      throw new FoundryError('provider must be a string', 'bad_config');
    config.provider = assertProviderId(body.provider);
  }
  if (body.model !== undefined) {
    if (typeof body.model !== 'string' || !body.model.trim()) {
      throw new FoundryError('model must be a non-empty string', 'bad_config');
    }
    config.model = body.model.trim();
  }
  if (body.repairs !== undefined) {
    if (
      typeof body.repairs !== 'number' ||
      !Number.isInteger(body.repairs) ||
      body.repairs < 0 ||
      body.repairs > 4
    ) {
      throw new FoundryError('repairs must be an integer from 0 to 4', 'bad_config');
    }
    config.repairs = body.repairs;
  }
  if (body.providers !== undefined) {
    if (!body.providers || typeof body.providers !== 'object' || Array.isArray(body.providers)) {
      throw new FoundryError('providers must be an object', 'bad_config');
    }
    for (const [id, entry] of Object.entries(body.providers as Record<string, unknown>)) {
      config.providers.push(parseCustomProvider(id, entry, label));
    }
  }
  return config;
}

function parseCustomProvider(id: string, entry: unknown, label: string): CustomProvider {
  assertProviderId(id);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new FoundryError(`${label} provider ${id} must be an object`, 'bad_config');
  }
  const body = entry as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (
      !['kind', 'baseUrl', 'apiKeyEnv', 'apiKeyOptional', 'allowLoopback', 'model'].includes(key)
    ) {
      throw new FoundryError(`provider ${id} has unknown key "${key}"`, 'bad_config');
    }
  }
  if (body.kind !== 'mock' && body.kind !== 'openai' && body.kind !== 'anthropic') {
    throw new FoundryError(`provider ${id} kind must be mock, openai, or anthropic`, 'bad_config');
  }
  if (typeof body.model !== 'string' || !body.model.trim()) {
    throw new FoundryError(`provider ${id} needs a model`, 'bad_config');
  }
  const apiKeyEnv =
    typeof body.apiKeyEnv === 'string'
      ? [body.apiKeyEnv]
      : Array.isArray(body.apiKeyEnv)
        ? body.apiKeyEnv
        : ['FOUNDRY_API_KEY'];
  if (!apiKeyEnv.every((name) => typeof name === 'string' && /^[A-Z][A-Z0-9_]{0,64}$/.test(name))) {
    throw new FoundryError(`provider ${id} apiKeyEnv must be env var names`, 'bad_config');
  }
  const custom: CustomProvider = {
    id,
    kind: body.kind,
    apiKeyEnv: apiKeyEnv as string[],
    model: body.model.trim(),
  };
  if (body.apiKeyOptional === true) custom.apiKeyOptional = true;
  if (body.allowLoopback === true) custom.allowLoopback = true;
  if (body.baseUrl !== undefined) {
    if (typeof body.baseUrl !== 'string')
      throw new FoundryError(`provider ${id} baseUrl must be a string`, 'bad_config');
    assertProviderBaseUrl(body.baseUrl, { allowLoopback: custom.allowLoopback === true });
    custom.baseUrl = body.baseUrl;
  }
  if (custom.kind === 'openai' && !custom.baseUrl) {
    throw new FoundryError(`provider ${id} needs a baseUrl`, 'bad_config');
  }
  return custom;
}

function isEnoent(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

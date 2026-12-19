import { FoundryError } from './errors.js';

export type ProviderKind = 'mock' | 'openai' | 'anthropic';

export interface ProviderPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl?: string;
  apiKeyEnv: readonly string[];
  apiKeyOptional?: boolean;
  allowLoopback?: boolean;
  model: string;
  modelEnv?: readonly string[];
}

export const PROVIDER_ID = /^[a-z][a-z0-9-]{0,48}$/;

export const BUILTIN_PROVIDERS: readonly ProviderPreset[] = [
  {
    id: 'mock',
    label: 'Mock heuristic',
    kind: 'mock',
    apiKeyEnv: [],
    model: 'mock-heuristic-v1',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: ['OPENAI_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'gpt-4o-mini',
    modelEnv: ['OPENAI_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'anthropic',
    apiKeyEnv: ['ANTHROPIC_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'claude-sonnet-4-5',
    modelEnv: ['ANTHROPIC_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnv: ['GROQ_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'llama-3.3-70b-versatile',
    modelEnv: ['GROQ_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: ['OPENROUTER_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'openai/gpt-4o-mini',
    modelEnv: ['OPENROUTER_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'together',
    label: 'Together',
    kind: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    apiKeyEnv: ['TOGETHER_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    modelEnv: ['TOGETHER_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    kind: 'openai',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    apiKeyEnv: ['FIREWORKS_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    modelEnv: ['FIREWORKS_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: ['DEEPSEEK_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'deepseek-chat',
    modelEnv: ['DEEPSEEK_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'mistral',
    label: 'Mistral',
    kind: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnv: ['MISTRAL_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'mistral-small-latest',
    modelEnv: ['MISTRAL_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'xai',
    label: 'xAI',
    kind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    apiKeyEnv: ['XAI_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'grok-4-1-fast-non-reasoning',
    modelEnv: ['XAI_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'gemini',
    label: 'Gemini',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKeyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FOUNDRY_API_KEY'],
    model: 'gemini-2.0-flash',
    modelEnv: ['GEMINI_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKeyEnv: ['OLLAMA_API_KEY', 'FOUNDRY_API_KEY'],
    apiKeyOptional: true,
    allowLoopback: true,
    model: 'llama3.2',
    modelEnv: ['OLLAMA_MODEL', 'FOUNDRY_MODEL'],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKeyEnv: ['LMSTUDIO_API_KEY', 'FOUNDRY_API_KEY'],
    apiKeyOptional: true,
    allowLoopback: true,
    model: 'local-model',
    modelEnv: ['LMSTUDIO_MODEL', 'FOUNDRY_MODEL'],
  },
];

export function assertProviderId(id: string): string {
  if (!PROVIDER_ID.test(id)) {
    throw new FoundryError(`provider "${id}" must be a short lowercase slug`, 'bad_provider');
  }
  return id;
}

export function builtinProvider(id: string): ProviderPreset | undefined {
  return BUILTIN_PROVIDERS.find((preset) => preset.id === id);
}

export function firstEnv(
  env: Record<string, string | undefined>,
  names: readonly string[] | undefined,
): string | undefined {
  if (!names) return undefined;
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

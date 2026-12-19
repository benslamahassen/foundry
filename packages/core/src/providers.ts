import { generateChanges } from './codegen.js';
import { FoundryError, errorMessage } from './errors.js';
import { heuristicPlan } from './plan.js';
import { asObject, parseModelJson, readPayload, redact, truncate } from './text.js';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'text' | 'json';
}

export interface LlmResponse {
  content: string;
  model: string;
  provider: string;
}

export interface LlmProvider {
  readonly id: string;
  complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}

export interface FetchLike {
  (input: string, init: RequestInit): Promise<Response>;
}

const BLOCKED_HOSTS = new Set(['metadata.google.internal', 'metadata.internal']);

export function assertProviderBaseUrl(raw: string, options: { allowLoopback: boolean }): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FoundryError('provider base URL is invalid', 'bad_provider_url');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new FoundryError(
      'provider base URL cannot include credentials, a query, or a hash',
      'bad_provider_url',
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (BLOCKED_HOSTS.has(host) || host.endsWith('.internal') || host === '169.254.169.254') {
    throw new FoundryError('provider base URL is blocked', 'bad_provider_url');
  }
  if (isBlockedAddress(host) && !(loopback && options.allowLoopback)) {
    throw new FoundryError('provider base URL points at a non-public address', 'bad_provider_url');
  }
  if (loopback && !options.allowLoopback) {
    throw new FoundryError('loopback provider URLs are disabled', 'bad_provider_url');
  }
  if (url.protocol === 'http:' && !(loopback && options.allowLoopback)) {
    throw new FoundryError('provider base URL must use https', 'bad_provider_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FoundryError('provider base URL must be http or https', 'bad_provider_url');
  }
  return url;
}

function isBlockedAddress(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const parts = [v4[1], v4[2], v4[3], v4[4]].map((part) => Number(part));
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (host.includes(':')) {
    return (
      host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')
    );
  }
  return false;
}

export function joinProviderUrl(baseRaw: string, suffix: string, allowLoopback: boolean): string {
  const base = assertProviderBaseUrl(baseRaw, { allowLoopback });
  const href = base.href.endsWith('/') ? base.href : `${base.href}/`;
  return new URL(suffix, href).href;
}

export class MockProvider implements LlmProvider {
  readonly id = 'mock';

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
    const payload = asObject(readPayload(request.messages), 'bad_prompt');
    let content = '';
    if (system.includes('foundry.plan.v1')) {
      const tasks = heuristicPlan({
        title: typeof payload.title === 'string' ? payload.title : 'Untitled spec',
        context: typeof payload.context === 'string' ? payload.context : '',
        requirements: Array.isArray(payload.requirements)
          ? payload.requirements.filter((item): item is string => typeof item === 'string')
          : [],
      });
      content = JSON.stringify({ tasks });
    } else if (system.includes('foundry.implement.v1')) {
      const task = asObject(payload.task, 'bad_prompt');
      const changes = mockChanges(task, payload);
      content = JSON.stringify({
        summary: `Implemented ${typeof task.id === 'string' ? task.id : 'task'} with the mock heuristic.`,
        changes,
      });
    } else if (system.includes('foundry.review.v1')) {
      const patch = typeof payload.patch === 'string' ? payload.patch : '';
      const marked = patch.includes('FIXME(foundry)');
      const verdict = patch.includes('+++ ') && !marked ? 'approve' : 'request_changes';
      const summary =
        verdict === 'approve'
          ? 'approve: the patch is non-empty and has no blocking marker.'
          : marked
            ? 'request_changes: the patch contains FIXME(foundry).'
            : 'request_changes: the patch is empty.';
      content = JSON.stringify({
        verdict,
        summary,
        comments: [],
      });
    } else {
      throw new FoundryError('mock provider did not recognize the prompt', 'bad_prompt');
    }
    parseModelJson(content);
    return { content, model: 'mock-heuristic-v1', provider: this.id };
  }
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: string;

  constructor(
    private readonly options: {
      id?: string;
      apiKey: string;
      model: string;
      baseUrl: string;
      allowLoopback?: boolean;
      apiKeyOptional?: boolean;
      fetchImpl?: FetchLike;
      timeoutMs?: number;
    },
  ) {
    this.id = options.id ?? 'openai';
  }

  async complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const allowLoopback = this.options.allowLoopback ?? true;
    const url = joinProviderUrl(this.options.baseUrl, 'chat/completions', allowLoopback);
    const body = {
      model: this.options.model,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 2_048,
      messages: request.messages,
      ...(request.responseFormat === 'json' ? { response_format: { type: 'json_object' } } : {}),
    };
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
    else if (!this.options.apiKeyOptional) {
      throw new FoundryError('OPENAI_API_KEY is empty', 'missing_api_key');
    }
    const json = await postJson(
      url,
      headers,
      body,
      this.options.fetchImpl,
      this.options.timeoutMs ?? 60_000,
      signal,
      'openai',
    );
    const choice = firstOf(asObject(json, 'provider_error').choices);
    const message = asObject(asObject(choice, 'provider_error').message, 'provider_error');
    return {
      content: readModelContent(message.content),
      model: this.options.model,
      provider: this.id,
    };
  }
}

export class AnthropicProvider implements LlmProvider {
  readonly id: string;

  constructor(
    private readonly options: {
      id?: string;
      apiKey: string;
      model: string;
      baseUrl?: string;
      fetchImpl?: FetchLike;
      timeoutMs?: number;
    },
  ) {
    this.id = options.id ?? 'anthropic';
  }

  async complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const url = joinProviderUrl(
      this.options.baseUrl ?? 'https://api.anthropic.com',
      'v1/messages',
      false,
    );
    const system = request.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const messages = request.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({ role: message.role, content: message.content }));
    const json = await postJson(
      url,
      {
        'x-api-key': this.options.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      {
        model: this.options.model,
        max_tokens: request.maxTokens ?? 2_048,
        temperature: request.temperature ?? 0,
        system,
        messages,
      },
      this.options.fetchImpl,
      this.options.timeoutMs ?? 60_000,
      signal,
      'anthropic',
    );
    return {
      content: readModelContent(asObject(json, 'provider_error').content),
      model: this.options.model,
      provider: this.id,
    };
  }
}

export type ProviderConfig =
  | { kind: 'mock'; id?: string }
  | {
      kind: 'openai';
      id?: string;
      apiKey: string;
      model: string;
      baseUrl: string;
      allowLoopback?: boolean;
      apiKeyOptional?: boolean;
      fetchImpl?: FetchLike;
    }
  | {
      kind: 'anthropic';
      id?: string;
      apiKey: string;
      model: string;
      baseUrl?: string;
      fetchImpl?: FetchLike;
    };

export function createProvider(config: ProviderConfig): LlmProvider {
  if (config.kind === 'mock') return new MockProvider();
  if (!config.apiKey.trim() && !(config.kind === 'openai' && config.apiKeyOptional)) {
    throw new FoundryError(
      config.kind === 'openai' ? 'provider API key is empty' : 'ANTHROPIC_API_KEY is empty',
      'missing_api_key',
    );
  }
  if (config.kind === 'openai') return new OpenAiCompatibleProvider(config);
  return new AnthropicProvider(config);
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  fetchImpl: FetchLike | undefined,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  provider: string,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await (fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted) throw new FoundryError('the run was cancelled', 'cancelled');
    throw new FoundryError(
      `${provider} request failed: ${redact(errorMessage(error))}`,
      'provider_error',
    );
  }
  const text = await response.text();
  if (!response.ok) {
    throw new FoundryError(
      `${provider} returned ${response.status}: ${redact(truncate(text, 400))}`,
      'provider_error',
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FoundryError(`${provider} returned invalid JSON`, 'provider_error');
  }
}

function mockChanges(
  task: Record<string, unknown>,
  payload: Record<string, unknown>,
): ReturnType<typeof generateChanges> {
  if (payload.repair && Array.isArray(payload.originalTasks)) {
    const changes = payload.originalTasks.flatMap((entry) => {
      const original = asObject(entry, 'bad_prompt');
      const scope = Array.isArray(original.scope)
        ? original.scope.filter((item): item is string => typeof item === 'string')
        : [];
      return generateChanges({
        id: typeof original.id === 'string' ? original.id : 'task',
        title: typeof original.title === 'string' ? original.title : 'Task',
        acceptance: typeof original.acceptance === 'string' ? original.acceptance : '',
        scope,
      });
    });
    if (changes.length === 0)
      throw new FoundryError('mock repair had no original tasks', 'codegen');
    return changes;
  }
  const scope = Array.isArray(task.scope)
    ? task.scope.filter((item): item is string => typeof item === 'string')
    : [];
  return generateChanges({
    id: typeof task.id === 'string' ? task.id : 'task',
    title: typeof task.title === 'string' ? task.title : 'Task',
    acceptance: typeof task.acceptance === 'string' ? task.acceptance : '',
    scope,
  });
}

function firstOf(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) {
    throw new FoundryError('provider response did not include a choice', 'provider_error');
  }
  return value[0];
}

function readModelContent(content: unknown): string {
  if (typeof content === 'string' && content.trim()) return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string')
          return part.text;
        return '';
      })
      .join('');
    if (text.trim()) return text;
  }
  throw new FoundryError('provider response did not include text', 'empty_model_response');
}

import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return truncate(cleaned, LIMITS.titleChars) || 'Untitled spec';
}

export function normalizeNewlines(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.length === 0) return '';
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

export function byteLength(content: string): number {
  return new TextEncoder().encode(content).byteLength;
}

export function redact(text: string): string {
  return text
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/\bgsk_[A-Za-z0-9_-]{8,}/g, 'gsk_***')
    .replace(/\bAIza[A-Za-z0-9_-]{8,}/g, 'AIza***')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{6,}/gi, 'Bearer ***')
    .replace(/\b(api[_-]?key|token|secret|authorization)\b\s*[:=]\s*\S+/gi, '$1=***');
}

export function asObject(value: unknown, code = 'bad_json'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundryError('expected a JSON object', code);
  }
  return value as Record<string, unknown>;
}

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FoundryError(`${field} must be a non-empty string`, 'bad_json');
  }
  return value;
}

export function parseModelJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const raw = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new FoundryError('model returned invalid JSON', 'invalid_model_json');
  }
}

export function readPayload(messages: readonly { role: string; content: string }[]): unknown {
  const user = [...messages].reverse().find((message) => message.role === 'user');
  const match = user
    ? /<foundry-payload>\n([\s\S]*)\n<\/foundry-payload>/.exec(user.content)
    : null;
  const raw = match?.[1];
  if (!raw) throw new FoundryError('prompt is missing its payload', 'bad_prompt');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new FoundryError('prompt payload is invalid JSON', 'bad_prompt');
  }
}

export function payloadMessages(
  system: string,
  payload: unknown,
): { role: 'system' | 'user'; content: string }[] {
  return [
    { role: 'system', content: system },
    { role: 'user', content: `<foundry-payload>\n${JSON.stringify(payload)}\n</foundry-payload>` },
  ];
}

export function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

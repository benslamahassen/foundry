import { escapeCell } from './text.js';

export interface ReportState {
  id: string;
  status: string;
  providerId: string;
  mode: string;
  updatedAt: string;
  error?: string;
  patch: string;
  spec: { title: string };
  tasks: readonly {
    id: string;
    status: string;
    title: string;
    scope: readonly string[];
    summary?: string;
    error?: string;
  }[];
  gates: readonly { name: string; status: string; detail: string }[];
  config: { localCommands: readonly string[] };
  repairs?: readonly { attempt: number; reason: string; taskIds: readonly string[] }[];
  handoff?: { owner: string; stop: string; reason: string };
}

export function renderReport(state: ReportState): string {
  const succeeded = state.tasks.filter((task) => task.status === 'succeeded').length;
  const lines = [
    `# Foundry report: ${state.spec.title}`,
    '',
    `- Run: \`${state.id}\``,
    `- Status: ${state.status}`,
    `- Provider: ${state.providerId}`,
    `- Mode: ${state.mode}`,
    `- Tasks: ${succeeded}/${state.tasks.length} succeeded`,
    `- Updated: ${state.updatedAt}`,
  ];
  if (state.error) lines.push(`- Error: ${state.error}`);
  if (state.handoff) {
    lines.push(`- Handoff: ${state.handoff.stop} (${state.handoff.owner})`);
    lines.push(`- Handoff reason: ${state.handoff.reason}`);
  }
  lines.push('', '## Tasks', '');
  if (state.tasks.length === 0) lines.push('No tasks were planned.');
  for (const task of state.tasks) {
    lines.push(
      `### ${task.id} — ${task.status}`,
      '',
      task.title,
      '',
      `Scope: ${task.scope.join(', ')}`,
    );
    if (task.summary) lines.push('', task.summary);
    if (task.error) lines.push('', `Error: ${task.error}`);
    lines.push('');
  }
  if (state.repairs && state.repairs.length > 0) {
    lines.push('## Repairs', '');
    for (const repair of state.repairs) {
      lines.push(
        `- Attempt ${repair.attempt}: ${repair.reason} (${repair.taskIds.join(', ') || 'none'})`,
      );
    }
    lines.push('');
  }
  lines.push('## Gates', '');
  if (state.gates.length === 0) {
    lines.push('Gates did not run.');
  } else {
    lines.push('| Gate | Status | Detail |', '| --- | --- | --- |');
    for (const gate of state.gates) {
      lines.push(`| ${escapeCell(gate.name)} | ${gate.status} | ${escapeCell(gate.detail)} |`);
    }
  }
  if (state.config.localCommands.length > 0) {
    lines.push(
      '',
      '## Local commands',
      '',
      'These commands were declared on the spec. The hosted worker does not execute shell commands.',
    );
    for (const command of state.config.localCommands)
      lines.push(`- \`${command.replaceAll('`', '')}\``);
  }
  lines.push(
    '',
    '## Patch',
    '',
    state.patch ? `Unified diff, ${state.patch.length} characters.` : 'No patch.',
    '',
  );
  return lines.join('\n');
}

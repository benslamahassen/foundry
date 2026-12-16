const root = document.body;
const runId = root?.dataset.runId;
document.querySelector('meta[http-equiv="refresh"]')?.remove();
if (root?.hasAttribute('data-poll') && runId) {
  const terminal = new Set(['succeeded', 'failed', 'cancelled']);
  let pending = false;
  const timer = window.setInterval(async () => {
    if (pending) return;
    pending = true;
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
        headers: { accept: 'application/json' },
      });
      if (!response.ok) return;
      const state = await response.json();
      if (!state || typeof state !== 'object') return;
      const known = document.querySelectorAll('[data-task]').length;
      if (Array.isArray(state.tasks) && state.tasks.length !== known) {
        window.clearInterval(timer);
        window.location.reload();
        return;
      }
      paint(state);
      if (terminal.has(state.status)) {
        window.clearInterval(timer);
        window.location.reload();
      }
    } catch {
      /* meta refresh covers a failed poll */
    } finally {
      pending = false;
    }
  }, 1000);
}

function paint(state) {
  const status = text(state.status);
  const statusNode = document.querySelector('[data-run-status]');
  if (statusNode) {
    statusNode.textContent = status;
    statusNode.className = `status ${token(status)}`;
  }
  const errorNode = document.querySelector('[data-run-error]');
  if (errorNode) {
    const message = text(state.error);
    errorNode.textContent = message;
    errorNode.classList.toggle('hidden', message.length === 0);
  }
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  for (const task of tasks) {
    if (!task || typeof task !== 'object') continue;
    const id = text(task.id);
    const node = document.querySelector(`[data-task="${cssEscape(id)}"]`);
    const label = node?.querySelector('[data-task-status]');
    const taskStatus = token(text(task.status));
    if (label) label.textContent = taskStatus;
    node?.setAttribute('data-status', taskStatus);
    const graph = document.querySelector(`[data-node="${cssEscape(id)}"]`);
    graph?.setAttribute('data-status', taskStatus);
  }
  const logs = Array.isArray(state.logs) ? state.logs.slice(-80) : [];
  const list = document.querySelector('[data-logs]');
  if (list) {
    list.replaceChildren();
    for (const entry of logs) {
      if (!entry || typeof entry !== 'object') continue;
      const item = document.createElement('li');
      const time = document.createElement('time');
      const stamp = text(entry.ts);
      time.dateTime = stamp;
      time.textContent = stamp.length >= 19 ? stamp.slice(11, 19) : stamp;
      const message = document.createElement('span');
      message.textContent = text(entry.message);
      item.append(time, message);
      list.append(item);
    }
    const empty = document.querySelector('[data-empty-logs]');
    if (empty) empty.hidden = logs.length > 0;
  }
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

function token(value) {
  return [
    'created',
    'planning',
    'running',
    'verifying',
    'succeeded',
    'failed',
    'cancelled',
    'pending',
    'blocked',
  ].includes(value)
    ? value
    : 'unknown';
}

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, '');
}

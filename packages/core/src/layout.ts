export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  layer: number;
}

export interface LayoutEdge {
  from: string;
  to: string;
}

export interface Layout {
  width: number;
  height: number;
  nodeWidth: number;
  nodeHeight: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

export function layoutTasks(
  tasks: readonly { id: string; dependsOn: readonly string[] }[],
  options?: { nodeWidth?: number; nodeHeight?: number; gapX?: number; gapY?: number; pad?: number },
): Layout {
  const nodeWidth = options?.nodeWidth ?? 188;
  const nodeHeight = options?.nodeHeight ?? 68;
  const gapX = options?.gapX ?? 56;
  const gapY = options?.gapY ?? 28;
  const pad = options?.pad ?? 20;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const layers = new Map<string, number>();

  const layerOf = (id: string, stack: Set<string>): number => {
    const cached = layers.get(id);
    if (cached !== undefined) return cached;
    if (stack.has(id)) return 0;
    stack.add(id);
    const deps = byId.get(id)?.dependsOn ?? [];
    const layer = deps.length === 0 ? 0 : Math.max(...deps.map((dep) => layerOf(dep, stack))) + 1;
    stack.delete(id);
    layers.set(id, layer);
    return layer;
  };

  for (const task of tasks) layerOf(task.id, new Set());

  const grouped = new Map<number, string[]>();
  for (const task of tasks) {
    const layer = layers.get(task.id) ?? 0;
    const list = grouped.get(layer) ?? [];
    list.push(task.id);
    grouped.set(layer, list);
  }

  const layerIndexes = [...grouped.keys()].sort((a, b) => a - b);
  const tallest = Math.max(1, ...[...grouped.values()].map((ids) => ids.length));
  const width =
    pad * 2 + layerIndexes.length * nodeWidth + Math.max(0, layerIndexes.length - 1) * gapX;
  const height = pad * 2 + tallest * nodeHeight + Math.max(0, tallest - 1) * gapY;
  const nodes: LayoutNode[] = [];

  for (const layer of layerIndexes) {
    const ids = grouped.get(layer) ?? [];
    const columnHeight = ids.length * nodeHeight + Math.max(0, ids.length - 1) * gapY;
    const top = pad + (height - pad * 2 - columnHeight) / 2;
    ids.forEach((id, index) => {
      nodes.push({
        id,
        layer,
        x: pad + layer * (nodeWidth + gapX),
        y: top + index * (nodeHeight + gapY),
      });
    });
  }

  const edges = tasks.flatMap((task) => task.dependsOn.map((from) => ({ from, to: task.id })));
  return { width, height, nodeWidth, nodeHeight, nodes, edges };
}

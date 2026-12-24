/** Everything an agent can see or do. Changing a world is how a case gets its fault. */
export interface Tool {
  description: string;
  params: Record<string, "string" | "number">;
  /** Calling this tool settles the case. */
  final?: true;
  run?: (world: World, args: Record<string, unknown>) => unknown;
}
export interface Article { id: string; title: string; body: string }
export interface World {
  agent: string;
  system: string[];
  records: Record<string, Record<string, unknown>>;
  articles: Article[];
  tools: Record<string, Tool>;
}

export function toolDefinitions(world: World) {
  return Object.entries(world.tools).map(([name, t]) => ({
    type: "function" as const,
    function: {
      name, description: t.description,
      parameters: {
        type: "object",
        properties: Object.fromEntries(Object.entries(t.params).map(([k, type]) => [k, { type }])),
        required: Object.keys(t.params),
      },
    },
  }));
}

export function callTool(world: World, name: string, args: Record<string, unknown>): unknown {
  const tool = world.tools[name];
  if (!tool) return { error: `unknown tool ${name}` };
  return tool.run ? tool.run(world, args) : { ok: true };
}

export const lookup = (key: string) => (w: World, args: Record<string, unknown>): unknown => w.records[String(args[key])] ?? { error: "not found" };
export const searchArticles = (w: World): unknown => ({ results: w.articles });

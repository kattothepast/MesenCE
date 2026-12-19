import type { Tool } from "@modelcontextprotocol/server";
import {
  hostCall,
  inlinePngFromBase64,
  okStructured,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const PPU_TOOLS: Tool[] = [
  {
    name: "mesen_ppu_view",
    description: "PPU tiles|tilemap|sprites|palette. Default is structured metadata. preview:true attaches a PNG.",
    inputSchema: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["tiles", "tilemap", "sprites", "palette"] },
        preview: { type: "boolean", default: false },
        layer: { type: "integer", minimum: 0, default: 0 },
        start: { type: "integer", minimum: 0, default: 0 },
        columns: { type: "integer", minimum: 1, maximum: 32, default: 16 },
        rows: { type: "integer", minimum: 1, maximum: 32, default: 16 },
        format: { type: "integer", minimum: 0 },
        palette: { type: "integer", minimum: 0, default: 0 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
];

export async function handlePpuTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  if (name !== "ppu_view") return null;
  const r = await hostCall<Record<string, unknown>>(ctx, "ppu_view", "ppu_view", {
    kind: p.kind,
    preview: p.preview === true,
    layer: p.layer ?? 0,
    start: p.start ?? 0,
    columns: p.columns ?? 16,
    rows: p.rows ?? 16,
    format: p.format,
    palette: p.palette ?? 0,
    limit: p.limit ?? 50,
    offset: p.offset ?? 0,
  });
  const png = typeof r.png_base64 === "string" ? r.png_base64 : "";
  const image = png ? inlinePngFromBase64(png).image : undefined;
  const payload = { ...r };
  delete payload.png_base64;
  return okStructured(`ppu_view ${String(p.kind)}`, payload, image);
}

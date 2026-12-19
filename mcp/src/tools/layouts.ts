import type { Tool } from "@modelcontextprotocol/server";
import { formatFieldValue, loadLayouts, resolveLayoutGroup } from "../layouts.js";
import { decodeWidth, encodeWidth, widthBytes } from "../memory-ops.js";
import { captureScreenshot } from "./core.js";
import {
  currentStatus,
  hostCall,
  okStructured,
  paginate,
  readDomainBytes,
  resolvedDomain,
  tempScreenshotPath,
  writeDomainBytes,
  type ToolContext,
  type ToolResult,
} from "./shared.js";

export const LAYOUT_TOOLS: Tool[] = [
  {
    name: "mesen_layout",
    description: "Layout list|observe|write. Fields use Mesen domain names such as snesWorkRam.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "observe", "write"] },
        layout: { type: "string" },
        group: { type: "string" },
        screenshot: { type: "boolean", default: false },
        raw: { type: "boolean", default: false },
        values: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
  },
];

async function activeSystem(ctx: ToolContext): Promise<string | null> {
  const cached = ctx.bh.getSystemId();
  if (cached !== null) return cached;
  const info = await hostCall<Record<string, unknown>>(ctx, "layout", "get_info");
  if (typeof info.console === "string") ctx.bh.setSystemId?.(info.console);
  return typeof info.console === "string" ? info.console : null;
}

export async function observeLayout(
  ctx: ToolContext,
  layoutName: string,
  groupName: string,
  opts: { screenshot?: boolean; raw?: boolean } = {},
): Promise<{ fields: Record<string, unknown>; image?: { type: "image"; data: string; mimeType: "image/png" }; screenshot_path?: string; screenshot_error?: string }> {
  const loaded = loadLayouts(ctx.layoutsDir);
  const { layout, group } = resolveLayoutGroup(loaded, layoutName, groupName);

  if (layout.system !== undefined) {
    const sys = await activeSystem(ctx);
    if (sys && sys.toLowerCase() !== layout.system.toLowerCase()) {
      throw new Error(
        `System mismatch for layout "${layout.name}": expected "${layout.system}", loaded core is "${sys}".`,
      );
    }
  }

  const values: number[] = [];
  for (const f of group.fields) {
    const domain = resolvedDomain(ctx, f.domain);
    const bytes = await readDomainBytes(ctx, domain, f.address, widthBytes(f.width));
    values.push(decodeWidth(bytes, f.width));
  }

  const fields: Record<string, unknown> = {};
  for (let i = 0; i < group.fields.length; i++) {
    const f = group.fields[i];
    fields[f.name] = opts.raw ? values[i] : formatFieldValue(f, values[i]);
  }

  const result: {
    fields: Record<string, unknown>;
    image?: { type: "image"; data: string; mimeType: "image/png" };
    screenshot_path?: string;
    screenshot_error?: string;
  } = { fields };

  if (opts.screenshot) {
    const screenshotPath = tempScreenshotPath("mesen-observe");
    result.screenshot_path = screenshotPath;
    const shot = await captureScreenshot(ctx, screenshotPath);
    if (shot.image) result.image = shot.image;
    else result.screenshot_error = shot.error;
  }
  return result;
}

export async function handleLayoutTool(
  name: string,
  p: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult | null> {
  if (name !== "layout") return null;
  const { layoutsDir } = ctx;

  if (p.action === "list") {
    const loaded = loadLayouts(layoutsDir);
    const layouts = Array.from(loaded.layouts.values()).map((def) => ({
      name: def.name,
      system: def.system ?? null,
      groups: Object.keys(def.groups),
    }));
    const page = paginate(layouts, p.limit, p.offset);
    return okStructured(`${page.total} layout(s)`, {
      layouts: page.items,
      errors: loaded.errors,
      limit: page.limit,
      offset: page.offset,
      total: page.total,
      has_more: page.has_more,
    });
  }

  if (p.action === "observe") {
    if (typeof p.layout !== "string" || typeof p.group !== "string") {
      throw new Error("layout(action='observe') requires layout and group");
    }
    const observed = await observeLayout(ctx, p.layout, p.group, {
      screenshot: Boolean(p.screenshot),
      raw: p.raw === true,
    });
    const payload: Record<string, unknown> = { layout: p.layout, group: p.group, fields: observed.fields };
    if (observed.screenshot_path) payload.screenshot_path = observed.screenshot_path;
    if (observed.screenshot_error) payload.screenshot_error = observed.screenshot_error;
    return okStructured(`observe ${p.layout}.${p.group}`, payload, observed.image);
  }

  if (p.action === "write") {
    if (typeof p.layout !== "string" || typeof p.group !== "string") {
      throw new Error("layout(action='write') requires layout and group");
    }
    const rawValues = p.values;
    if (typeof rawValues !== "object" || rawValues === null || Array.isArray(rawValues)) {
      throw new Error("layout(action='write') requires values mapping field names to integers");
    }
    const entries = Object.entries(rawValues as Record<string, unknown>);
    if (entries.length === 0) {
      throw new Error("layout(action='write') requires at least one field in values");
    }

    const loaded = loadLayouts(layoutsDir);
    const { layout, group } = resolveLayoutGroup(loaded, p.layout, p.group);
    const fieldMap = new Map(group.fields.map((f) => [f.name, f]));
    const widthMax = (w: string): number => (w === "u8" ? 0xff : w.startsWith("u16") ? 0xffff : 0xffffffff);
    const written: Record<string, number> = {};

    if (layout.system !== undefined) {
      const sys = await activeSystem(ctx);
      if (sys && sys.toLowerCase() !== layout.system.toLowerCase()) {
        throw new Error(
          `System mismatch for layout "${layout.name}": expected "${layout.system}", loaded core is "${sys}".`,
        );
      }
    }

    for (const [fieldName, val] of entries) {
      const def = fieldMap.get(fieldName);
      if (!def) {
        const avail = group.fields.map((f) => f.name).join(", ");
        throw new Error(`Unknown field "${fieldName}" in layout "${layout.name}" group "${p.group}". Available fields: ${avail || "(none)"}.`);
      }
      const max = widthMax(def.width);
      if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > max) {
        throw new Error(`Value ${String(val)} for field "${fieldName}" (${def.width}) must be an integer in 0..${max}.`);
      }
      const domain = resolvedDomain(ctx, def.domain);
      await writeDomainBytes(ctx, domain, def.address, encodeWidth(val, def.width));
      written[fieldName] = val;
    }

    return okStructured(`wrote ${entries.length} field(s)`, {
      written,
      status: await currentStatus(ctx),
    });
  }

  throw new Error(`layout requires action list, observe, or write (got ${String(p.action)})`);
}

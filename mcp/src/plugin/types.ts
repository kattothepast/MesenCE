export type HandlerKind = "preset_load" | "link_state" | "inventory";

export interface PluginToolDef {
  name: string;
  description: string;
  params: Record<string, unknown>;
  handler: { kind: HandlerKind };
}

export interface PluginCapabilities {
  shuffle_remap: boolean;
}

export interface PluginManifest {
  id: string;
  version: string;
  tools: PluginToolDef[];
  layouts: string[];
  symbols: Record<string, unknown>;
  presets: string;
  capabilities: PluginCapabilities;
}

export interface WriteStep {
  domain: string;
  address: number;
  width: "u8" | "u16le" | "bytes";
  value?: number;
  data?: number[];
}

export interface VerifyProbe {
  domain: string;
  address: number;
  width: "u8" | "u16le";
  equals: number;
  name: string;
}

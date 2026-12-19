export function toHostDomain(domain: unknown, _systemId: string | null): string {
  if (typeof domain === "string" && domain.length > 0) {
    const trimmed = domain.trim();
    return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
  }
  return "snesWorkRam";
}

export function adaptRequest(
  method: string,
  params: Record<string, unknown>,
  systemId: string | null,
): { method: string; params: Record<string, unknown> } {
  switch (method) {
    case "read_range":
      return {
        method,
        params: {
          domain: toHostDomain(params.domain, systemId),
          address: params.address ?? 0,
          length: params.length ?? 1,
        },
      };
    case "write_range": {
      const bytes = Array.isArray(params.bytes)
        ? (params.bytes as number[])
        : typeof params.data === "string"
          ? Array.from(Buffer.from(params.data, "base64"))
          : [];
      return {
        method,
        params: {
          domain: toHostDomain(params.domain, systemId),
          address: params.address ?? 0,
          data: Buffer.from(bytes.map((b) => b & 0xff)).toString("base64"),
        },
      };
    }
    case "set_input": {
      const port = typeof params.port === "number" ? params.port : 0;
      const src = (params.buttons && typeof params.buttons === "object" && !Array.isArray(params.buttons)
        ? params.buttons
        : params) as Record<string, unknown>;
      const buttons: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(src)) {
        if (k === "port" || k === "buttons" || k === "once") continue;
        buttons[k.toLowerCase()] = v === true;
      }
      return {
        method,
        params: {
          port,
          buttons,
          ...(params.once === true ? { once: true } : {}),
        },
      };
    }
    case "frame_advance":
      return {
        method,
        params: {
          count: params.count ?? 1,
          ...(params.timeout_ms !== undefined ? { timeout_ms: params.timeout_ms } : {}),
        },
      };
    case "mem_state":
      return {
        method,
        params: {
          op: params.op ?? params.action,
          ...(typeof params.data === "string" ? { data: params.data } : {}),
        },
      };
    default:
      return { method, params };
  }
}

export function isHostErrorPayload(msg: unknown): msg is { error: { message?: string; code?: string; hint?: string } } {
  if (typeof msg !== "object" || msg === null) return false;
  const rec = msg as Record<string, unknown>;
  if (rec.ok === false) return true;
  return typeof rec.error === "object" && rec.error !== null;
}

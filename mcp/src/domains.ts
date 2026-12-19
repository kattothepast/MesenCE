export function isSnesSystem(systemId: string | null | undefined): boolean {
  if (!systemId) return false;
  const s = systemId.trim().toLowerCase();
  return s === "snes" || s === "sfc" || s === "superfamicom" || s === "supernintendo";
}

export function resolveDomain(
  domain: string | undefined,
  _systemId: string | null | undefined,
): string | undefined {
  if (domain === undefined || domain.length === 0) return domain;
  const trimmed = domain.trim();
  if (trimmed.length === 0) return trimmed;
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

export function domainsForList(mesenDomains: string[]): string[] {
  return [...mesenDomains];
}

export function defaultDomainFor(systemId: string | null | undefined): string {
  if (!systemId) return "snesWorkRam";
  const s = systemId.trim().toLowerCase();
  if (s === "nes" || s === "famicom") return "nesInternalRam";
  if (s === "gb" || s === "gbc" || s === "gameboy") return "gbWorkRam";
  if (s === "gba") return "gbaIntWorkRam";
  if (s === "pce" || s === "tg16" || s === "pcengine") return "pceWorkRam";
  if (s === "sms" || s === "gg" || s === "sg") return "smsWorkRam";
  if (s === "ws" || s === "wsc") return "wsWorkRam";
  return "snesWorkRam";
}

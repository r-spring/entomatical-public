import type { Provider } from "./profiles";

export function memoryLimit(setting: unknown, provider: Provider, meminfoText: string): string | undefined {
  if (!setting || typeof setting !== "object") return;
  const value = (setting as Record<string, unknown>)[provider];
  if (typeof value !== "string") return;
  if (/^[1-9][0-9]*[MG]$/.test(value)) return value;
  if (value !== "auto") return;
  const available = /^MemAvailable:[ \t]+(\d+)[ \t]+kB[ \t]*\r?$/m.exec(meminfoText);
  if (!available) return;
  return `${Math.max(4096, Math.floor(Number(available[1]) / 1024) - 2048)}M`;
}

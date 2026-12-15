import * as fs from "fs";
import * as path from "path";
import { saveJson } from "./jobs";
import { errMsg, readJson } from "./util";
import type { HelperAttempt } from "./worker";

type ReceiptStatus = "pending" | "done" | "failed" | "cancelled";
interface ReceiptDecision { action: "apply" | "keep" | "restore" | "accept" | "auto" | "superseded" | "worked-after-done"; at: string }

export function openReceipt(file: string, base: Record<string, unknown>) {
  const startedAt = Date.now();
  let entry: Record<string, unknown> = { ...base, receiptStatus: "pending" as ReceiptStatus, startedAt: new Date(startedAt).toISOString() };
  const write = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); saveJson(file, { ...entry, at: new Date().toISOString() }); };
  write();
  const ended = (status: ReceiptStatus, fields: Record<string, unknown>) => {
    entry = { ...entry, ...fields, receiptStatus: status, endedAt: new Date().toISOString(), durationMs: Date.now() - startedAt };
    write();
  };
  return {
    file,
    set(fields: Record<string, unknown>) { entry = { ...entry, ...fields }; },
    done(fields: Record<string, unknown> = {}) { ended("done", fields); },
    failed(error: unknown, cancelled: boolean, fields: Record<string, unknown> = {}) {
      const attempts = (error as { attempts?: HelperAttempt[] })?.attempts;
      ended(cancelled ? "cancelled" : "failed", { ...(attempts ? { attempts } : {}), ...fields, error: errMsg(error) });
    },
  };
}

export function recordDecision(file: string, action: ReceiptDecision["action"]) {
  const entry = readJson<Record<string, unknown> | undefined>(file, undefined);
  if (!entry || typeof entry !== "object") return;
  entry.decisions = [...(Array.isArray(entry.decisions) ? entry.decisions : []), { action, at: new Date().toISOString() }];
  try { saveJson(file, entry); } catch { /* unreadable or locked receipt */ }
}

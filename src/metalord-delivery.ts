/** A single continuation for the settled turn. Persist before a provider write so reload cannot send it twice. */
export interface MetaLordDelivery {
  id: string; sender: string; senderSession: string | null; session?: string; turn: string; text: string;
  labelled?: true; at: number; before: number; priorPrompt?: string; wireHash?: string;
  obstacle: string; question?: string; questionAt?: string;
  state: "queued" | "sending" | "sent" | "acknowledged" | "superseded" | "failed";
  attempts: number; retryAt?: number; reason?: string;
}

export const metaLordWorkerPrompt = (instruction: string) => "From Meta Lord (workspace supervisor). Act within this card’s existing permissions.\n\n" + instruction;

export function metaLordPromptMatches(expected: string, recorded: string): boolean {
  const norm = (s: string) => s.replace(/\r\n/g, "\n").trim(), prompt = norm(recorded), text = norm(expected);
  return !!text && (prompt === text || (prompt.startsWith("Your Entomatical card is ") && prompt.endsWith("\n\n" + text)));
}

export const pendingMetaLordDelivery = (d?: MetaLordDelivery) => !!d && (d.state === "queued" || d.state === "sending" || d.state === "sent");

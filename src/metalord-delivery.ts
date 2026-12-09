/** A single continuation for the settled turn. Persist before a provider write so reload cannot send it twice. */
export interface MetaLordDelivery {
  id: string;
  sender: string;
  senderSession: string | null;
  session?: string;
  turn: string;
  text: string;
  /** Older receipts recorded an unlabelled transport. New sends and retries label their actual provider prompt. */
  labelled?: true;
  at: number;
  before: number;
  priorPrompt?: string;
  /** Exact launch prompt when the visible provider terminal adds its own resume instructions. */
  wireHash?: string;
  obstacle: string;
  question?: string;
  questionAt?: string;
  state: "queued" | "sending" | "sent" | "acknowledged" | "superseded" | "failed";
  attempts: number;
  retryAt?: number;
  reason?: string;
}

export function metaLordWorkerPrompt(instruction: string): string {
  return "From Meta Lord (workspace supervisor). Act within this card’s existing permissions.\n\n" + instruction;
}

export function metaLordPromptMatches(expected: string, recorded: string): boolean {
  const normalize = (s: string) => s.replace(/\r\n/g, "\n").trim();
  const prompt = normalize(recorded), text = normalize(expected);
  return !!text && (prompt === text || (prompt.startsWith("Your Entomatical card is ") && prompt.endsWith("\n\n" + text)));
}

export function pendingMetaLordDelivery(delivery?: MetaLordDelivery): boolean {
  return !!delivery && (delivery.state === "queued" || delivery.state === "sending" || delivery.state === "sent");
}

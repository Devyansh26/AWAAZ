/**
 * Facts the agent has gathered during a run.
 *
 * This is what makes a multi-app task possible. Sub-goal 2 reads the flight status in a
 * browser; sub-goal 3 writes it into a WhatsApp message. Nothing survives between those
 * two except what was deliberately remembered here, so the scratchpad goes into every
 * prompt and the `remember` tool is how the model puts things in it.
 *
 * Deliberately a flat string map: anything richer would need the model to agree on a
 * shape, and it has enough to think about.
 */
export class Scratchpad {
  private readonly facts = new Map<string, string>();

  /** Caps growth so a confused agent cannot fill the prompt with its own notes. */
  private static readonly MAX_FACTS = 24;

  /** Stores a fact, replacing any earlier value for the same key. */
  remember(key: string, value: string): void {
    const normalised = key.trim();
    if (normalised.length === 0) {
      return;
    }
    if (
      !this.facts.has(normalised) &&
      this.facts.size >= Scratchpad.MAX_FACTS
    ) {
      // Drop the oldest rather than refusing: later facts are usually the relevant ones.
      const oldest = this.facts.keys().next();
      if (!oldest.done) {
        this.facts.delete(oldest.value);
      }
    }
    this.facts.set(normalised, value.trim());
  }

  get(key: string): string | undefined {
    return this.facts.get(key);
  }

  get size(): number {
    return this.facts.size;
  }

  /** Plain object for the run history and the UI. */
  toObject(): Record<string, string> {
    return Object.fromEntries(this.facts);
  }

  /** Prompt form. Empty string when there is nothing yet, so no section is rendered. */
  toPromptSection(): string {
    if (this.facts.size === 0) {
      return '';
    }
    return [...this.facts]
      .map(([key, value]) => `- ${key}: ${value}`)
      .join('\n');
  }
}

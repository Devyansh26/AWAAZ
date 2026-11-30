/** Where the time went. Milliseconds by stage, kept with the run and shown in Logs. */
export interface Timings {
  /** Trigger to open microphone. */
  readonly triggerToListening?: number;
  /** End of speech to transcript. */
  readonly speechToTranscript?: number;
  /** Transcript to first request to the model. */
  readonly transcriptToModel?: number;
  /** Average delay from asking for a sentence to hearing it. */
  readonly ttsToAudio?: number;
  /** Totals across the run. */
  readonly plan?: number;
  readonly observe?: number;
  readonly model?: number;
  readonly act?: number;
  /** Requests made to the model, the plan included. */
  readonly modelCalls?: number;
}

/** Adds up the stages of a run. */
export class Stopwatch {
  private readonly totals: Record<string, number> = {};

  constructor(private readonly now: () => number = Date.now) {}

  async time<T>(stage: string, work: () => Promise<T>): Promise<T> {
    const start = this.now();
    try {
      return await work();
    } finally {
      this.add(stage, this.now() - start);
    }
  }

  add(stage: string, ms: number): void {
    this.totals[stage] = (this.totals[stage] ?? 0) + ms;
  }

  snapshot(): Record<string, number> {
    return { ...this.totals };
  }
}

import type {
  ActionResult,
  ScreenSnapshot,
  ScrollDirection,
  UiNode,
} from '../../src/native/types';
import { FakeNativeBridge } from './FakeNativeBridge';

export interface FakeScreen {
  readonly pkg: string;
  readonly nodes: UiNode[];
  readonly scrollable?: boolean;
}

/**
 * A phone with memory: actions move it between named screens.
 *
 * Transitions are keyed `from:event`, where the event is `open:<app>`, `click:<node id>`,
 * `type:<text>`, `submit:<text>`, `scroll`, `back` or `home`. An event with no transition
 * changes nothing, which is what a dead button does.
 */
export class FakePhone extends FakeNativeBridge {
  constructor(
    private readonly map: Record<string, FakeScreen>,
    private readonly moves: Record<string, string>,
    public at: string,
  ) {
    super();
  }

  /** Everything typed on any phone, with the field it went into. Cleared by the test. */
  static readonly typed: { text: string; field: UiNode | undefined }[] = [];

  /** Every screen visited, in order. */
  readonly visited: string[] = [];

  private event(name: string): void {
    const next = this.moves[`${this.at}:${name}`] ?? this.moves[`*:${name}`];
    if (next) {
      this.at = next;
      this.visited.push(next);
    }
  }

  override async getSnapshot(): Promise<ScreenSnapshot> {
    const screen = this.map[this.at]!;
    this.screens = [
      {
        packageName: screen.pkg,
        nodes: screen.nodes,
        scrollableHint: screen.scrollable ?? false,
      },
    ];
    return super.getSnapshot();
  }

  private async did(
    run: Promise<ActionResult>,
    event: string,
  ): Promise<ActionResult> {
    const result = await run;
    if (result.success) {
      this.event(event);
    }
    return result;
  }

  override async openApp(app: string): Promise<ActionResult> {
    const result = await this.did(super.openApp(app), `open:${app}`);
    return { ...result, packageName: this.map[this.at]!.pkg, label: app };
  }

  override click(snapshotId: number, id: number): Promise<ActionResult> {
    return this.did(super.click(snapshotId, id), `click:${id}`);
  }

  override typeText(
    snapshotId: number,
    id: number,
    text: string,
    submit?: boolean,
  ): Promise<ActionResult> {
    FakePhone.typed.push({
      text,
      field: this.map[this.at]!.nodes.find(node => node.id === id),
    });
    return this.did(
      super.typeText(snapshotId, id, text, submit),
      `${submit ? 'submit' : 'type'}:${text}`,
    );
  }

  override scroll(direction: ScrollDirection): Promise<ActionResult> {
    return this.did(super.scroll(direction), 'scroll');
  }

  override back(): Promise<ActionResult> {
    return this.did(super.back(), 'back');
  }

  override home(): Promise<ActionResult> {
    return this.did(super.home(), 'home');
  }
}

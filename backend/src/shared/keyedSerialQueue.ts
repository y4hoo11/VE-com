// shared/keyedSerialQueue.ts
// キー（車両ID など）ごとに1列に並べて、1つずつ順に走らせる。ほかのキーの分は並行に走る（docs/architecture.md の 11.1）。
//   - 処理が例外を投げても列は止めない（例外は onError に渡す）
//   - 1件ごとに時間切れがある：timeoutMs たっても終わらない処理は待たずに次へ進む（その処理は止めずに走らせたまま。時間切れも、あとで失敗したことも onError に渡す）
//   - 種類（tag）を付けて足すと、まだ始まっていない同じ種類の分を捨てて、最新の1件だけを残せる（latest）。捨てるのはその種類の分だけ
//   - 何も残っていないキーは忘れる
// 列の長さに上限は付けていない（上限で捨てると、捨ててはいけない分まで捨てるため。たまらないようにするのは使う側。shared/mqttInbox.ts）

/** 足すときの指定 */
export interface PushOptions {
  /** 処理の種類（discard・latest で使う） */
  tag?: string;
  /** true なら、同じキーの列でまだ始まっていない同じ tag の分を捨ててから足す（最新の1件だけ残す） */
  latest?: boolean;
}

export class QueueTimeoutError extends Error {
  constructor(
    readonly key: string,
    readonly tag: string | undefined,
    readonly ms: number,
  ) {
    super(`キー ${key} の列の処理${tag ? `（${tag}）` : ''}が ${ms}ms で終わらないため、待たずに次へ進みます`);
    this.name = 'QueueTimeoutError';
  }
}

interface Item {
  work: () => Promise<void>;
  tag: string | undefined;
  /** 終わった・失敗した・時間切れになった・捨てられたときに呼ぶ */
  settle: () => void;
}

export class KeyedSerialQueue {
  private readonly lanes = new Map<string, Item[]>();

  /** timeoutMs：1件の処理を待つ長さ [ms] */
  constructor(
    private readonly onError: (e: unknown, where: { key: string; tag: string | undefined }) => void,
    private readonly timeoutMs = 10_000,
  ) {}

  /** key の列の最後に work を足す。返す Promise は、その work が終わった（失敗した・時間切れになった・捨てられた）ときに解決する */
  push(key: string, work: () => Promise<void>, options: PushOptions = {}): Promise<void> {
    const { tag, latest = false } = options;
    if (latest && tag !== undefined) this.discard(key, tag);
    return new Promise<void>((settle) => {
      const lane = this.lanes.get(key);
      const item: Item = { work, tag, settle };
      if (lane) {
        lane.push(item);
        return;
      }
      this.lanes.set(key, [item]);
      void this.drain(key);
    });
  }

  /** key の列でまだ始まっていない tag の分を捨てる（走っている分はそのまま） */
  discard(key: string, tag: string) {
    const lane = this.lanes.get(key);
    if (!lane) return;
    // 先頭は走っている分なので残す
    for (let i = lane.length - 1; i >= 1; i--) {
      if (lane[i].tag === tag) lane.splice(i, 1)[0].settle();
    }
  }

  private async drain(key: string) {
    const lane = this.lanes.get(key)!;
    while (lane.length > 0) {
      const item = lane[0];
      await this.runWithTimeout(key, item);
      lane.shift();
      item.settle();
    }
    this.lanes.delete(key);
  }

  private async runWithTimeout(key: string, item: Item) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const running = Promise.resolve().then(item.work);
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.onError(new QueueTimeoutError(key, item.tag, this.timeoutMs), { key, tag: item.tag });
        resolve();
      }, this.timeoutMs);
    });
    // 時間切れのあとで失敗したときも、失敗は知らせる
    const settled = running.catch((e) => this.onError(e, { key, tag: item.tag }));
    await Promise.race([settled, timeout]);
    clearTimeout(timer);
  }

  /** 列が残っているキーの数（テスト用） */
  get size() {
    return this.lanes.size;
  }

  /** key の列の長さ（走っている分を含む。テスト用） */
  lengthOf(key: string) {
    return this.lanes.get(key)?.length ?? 0;
  }
}

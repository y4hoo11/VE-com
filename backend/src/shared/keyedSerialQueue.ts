// shared/keyedSerialQueue.ts
// キー（車両ID など）ごとに1列に並べて、1つずつ順に走らせる。ほかのキーの分は並行に走る（docs/architecture.md の 11.1）。
// 処理が例外を投げても列は止めない（例外は onError に渡す）。何も残っていないキーは忘れる
export class KeyedSerialQueue {
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly onError: (e: unknown) => void) {}

  /** key の列の最後に work を足す。返す Promise は、その work が終わった（失敗した）ときに解決する */
  push(key: string, work: () => Promise<void>): Promise<void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.then(work).catch(this.onError);
    this.tails.set(key, run);
    void run.then(() => {
      if (this.tails.get(key) === run) this.tails.delete(key);
    });
    return run;
  }

  /** 列が残っているキーの数（テスト用） */
  get size() {
    return this.tails.size;
  }
}

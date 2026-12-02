// shared/application/unitOfWork.ts
// UnitOfWork のポート（トランザクションとロック）。全コンテキストの application が使う（docs/architecture.md の 11.1・12章）
//   - run に渡した処理は1つのトランザクションで走る。処理が例外を投げたら、書いたものは全部取り消される
//   - Repos は、そのトランザクションの中で読み書き・ロックする口。コンテキストごとに決める（例: dispatch/application/ports.ts の DispatchRepositories）
//   - ロックはトランザクションが終わるまで続く。ロックを取る順番は、コンテキストごとに1つに決めて ports.ts に書く（デッドロックを避けるため）
export interface UnitOfWork<Repos> {
  run<T>(work: (repos: Repos) => Promise<T>): Promise<T>;
}

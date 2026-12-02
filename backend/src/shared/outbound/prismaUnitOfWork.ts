// shared/outbound/prismaUnitOfWork.ts
// UnitOfWork（shared/application/unitOfWork.ts）の Prisma での実装。全コンテキストで使う。
// makeRepos で、トランザクションの中の Prisma のクライアントから、そのコンテキストのリポジトリを作る
// （例: dispatch/outbound/prismaDispatchRepositories.ts の dispatchRepositories）
import type { Prisma, PrismaClient } from '@prisma/client';
import type { UnitOfWork } from '../application/unitOfWork';

export class PrismaUnitOfWork<Repos> implements UnitOfWork<Repos> {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly makeRepos: (tx: Prisma.TransactionClient) => Repos,
  ) {}

  run<T>(work: (repos: Repos) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) => work(this.makeRepos(tx)));
  }
}

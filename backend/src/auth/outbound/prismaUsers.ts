// auth/outbound/prismaUsers.ts
// 利用者の読み書き（Users の実装。Prisma の users）。ユーザー名・メールアドレスの重複（DB の unique 制約）は duplicate で返す
// 管理者を残す確かめ（AUTH-029）は、管理者の行を SELECT … FOR UPDATE でロックしたトランザクションの中で行う
import { Prisma, Role, type PrismaClient } from '@prisma/client';
import type { DuplicateField, PublicUser, UserChange, UserWriteResult, Users } from '../application/ports';

// 画面に返す項目（パスワードのハッシュは返さない）
const PUBLIC_FIELDS = { id: true, username: true, email: true, role: true, createdAt: true } as const;
const AUTH_FIELDS = { id: true, username: true, role: true } as const;
const CREDENTIAL_FIELDS = { id: true, username: true, role: true, passwordHash: true } as const;

function duplicateField(error: unknown): DuplicateField | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return String(error.meta?.target ?? '').includes('email') ? 'email' : 'username';
  }
  return null;
}

async function write(run: () => Promise<PublicUser>): Promise<UserWriteResult> {
  try {
    return { kind: 'done', user: await run() };
  } catch (error) {
    const field = duplicateField(error);
    if (field) return { kind: 'duplicate', field };
    throw error;
  }
}

type Client = PrismaClient | Prisma.TransactionClient;

export class PrismaUsers implements Users {
  constructor(private readonly prisma: Client) {}

  findCredentialsByUsername(username: string) {
    return this.prisma.user.findUnique({ where: { username }, select: CREDENTIAL_FIELDS });
  }

  findCredentialsById(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: CREDENTIAL_FIELDS });
  }

  findAuthUser(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: AUTH_FIELDS });
  }

  findPublic(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: PUBLIC_FIELDS });
  }

  async findRole(id: string) {
    return (await this.prisma.user.findUnique({ where: { id }, select: { role: true } }))?.role ?? null;
  }

  list() {
    return this.prisma.user.findMany({ select: PUBLIC_FIELDS, orderBy: { createdAt: 'asc' } });
  }

  async adminIds() {
    return (await this.prisma.user.findMany({ where: { role: Role.ADMIN }, select: { id: true } })).map((u) => u.id);
  }

  create(data: { username: string; email: string; role: Role; passwordHash: string }) {
    return write(() => this.prisma.user.create({ data, select: PUBLIC_FIELDS }));
  }

  update(id: string, change: UserChange) {
    return write(() => this.prisma.user.update({ where: { id }, data: change, select: PUBLIC_FIELDS }));
  }

  async setPasswordHash(id: string, passwordHash: string) {
    await this.prisma.user.update({ where: { id }, data: { passwordHash } });
  }

  async delete(id: string) {
    await this.prisma.user.delete({ where: { id } });
  }

  withAdminsLocked<T>(work: (users: Users) => Promise<T>): Promise<T> {
    const run = async (tx: Prisma.TransactionClient) => {
      // 管理者の行を、id の順にロックする（2つの操作が、互いの持つ行を待ち合って止まらないように）。
      // 先の操作が管理者を削除・降格して確定するまで待つので、そのあとに読む管理者の数は、先の操作のあとの数になる
      await tx.$queryRaw`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id FOR UPDATE`;
      return work(new PrismaUsers(tx));
    };
    // 既定（接続を待つ 2 秒・全体 5 秒）より長くする。削除が重なってロックを待つ間に期限が来ると、断る文ではなく 500 になるため
    return '$transaction' in this.prisma ? this.prisma.$transaction(run, { maxWait: 5000, timeout: 15000 }) : run(this.prisma);
  }
}

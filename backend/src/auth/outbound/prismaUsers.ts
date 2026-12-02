// auth/outbound/prismaUsers.ts
// 利用者の読み書き（Users の実装。Prisma の users）。ユーザー名・メールアドレスの重複（DB の unique 制約）は duplicate で返す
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

export class PrismaUsers implements Users {
  constructor(private readonly prisma: PrismaClient) {}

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
}

// 画面の代わりに、backend の HTTP の API を呼ぶ。役割（ADMIN・OPERATOR・VIEWER）ごとに利用者を DB に作り、
// 本物のログイン（POST /api/login）でトークンをもらって付ける
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { testDb } from './db';

export type RoleName = keyof typeof Role;

/** 役割ごとの利用者の名前（シナリオの「操作: オペレーターの名前」などに使う） */
export const USER_NAMES: Record<RoleName, string> = {
  ADMIN: '管理者の花子',
  OPERATOR: 'オペ太郎',
  VIEWER: '閲覧のみる子',
};
/** テストの利用者のパスワード（だれも同じ。設定の変更のサインにも使う） */
export const TEST_PASSWORD = 'scenario-test-password';
const PASSWORD = TEST_PASSWORD;

export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
}

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    /** ログインでもらったトークン（画面の代わりに Socket.IO でつなぐときにも使う） */
    readonly token?: string,
    /** ログインした利用者（ログインしていないときは undefined） */
    readonly user?: { id: string; username: string; role: RoleName },
  ) {}

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.baseUrl}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* JSON でなければ文字列のまま */
    }
    return { status: res.status, body: parsed as T };
  }

  get<T = unknown>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body ?? {});
  }
  patch<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('PATCH', path, body ?? {});
  }
  put<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('PUT', path, body ?? {});
  }
  delete<T = unknown>(path: string) {
    return this.request<T>('DELETE', path);
  }
}

export class Api {
  constructor(readonly baseUrl: string) {}

  /** ログインしていない呼び出し */
  anonymous() {
    return new ApiClient(this.baseUrl);
  }

  /** その役割の利用者を DB に作り（いなければ）、ログインして、トークン付きで呼べるものを返す */
  async loginAs(role: RoleName, username = USER_NAMES[role]): Promise<ApiClient> {
    const db = testDb();
    await db.user.upsert({
      where: { username },
      update: {},
      // テストなので、パスワードのハッシュは弱くてよい（速さのため）
      create: { username, email: `${role.toLowerCase()}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}@example.test`, passwordHash: bcrypt.hashSync(PASSWORD, 4), role },
    });
    const res = await this.anonymous().post<{ token?: string; user?: { id: string; username: string; role: RoleName }; message?: string }>('/login', {
      username,
      password: PASSWORD,
    });
    if (res.status !== 200 || !res.body.token || !res.body.user) {
      throw new Error(`ログインできませんでした（${res.status}）: ${JSON.stringify(res.body)}`);
    }
    return new ApiClient(this.baseUrl, res.body.token, res.body.user);
  }
}

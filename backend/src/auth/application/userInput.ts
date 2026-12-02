// auth/application/userInput.ts
// 利用者の値のルール（ユーザー名・メールアドレス・パスワード・役割）。前の auth/userController.ts のまま。
// 認証は汎用のコンテキストなので domain（packages/domain）には置かない（docs/architecture.md の 10章）
import type { Role } from './ports';

export const USERNAME_MAX = 32;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 72; // bcrypt は 72 バイトより後ろを使わないため
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
export const ROLES: readonly Role[] = ['ADMIN', 'OPERATOR', 'VIEWER'];

/** 空白なしの 1〜32 文字（前後の空白は取る）。だめなら null */
export const readUsername = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= USERNAME_MAX && !/\s/.test(s) ? s : null;
};

export const readEmail = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length <= 254 && EMAIL_RE.test(s) ? s : null;
};

export const isRole = (v: unknown): v is Role => (ROLES as readonly unknown[]).includes(v);

export const isValidPassword = (v: unknown): v is string => typeof v === 'string' && v.length >= PASSWORD_MIN && v.length <= PASSWORD_MAX;

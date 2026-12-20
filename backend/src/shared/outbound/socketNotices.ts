// shared/outbound/socketNotices.ts
// 役割を選んで、ログインしている人の画面のベルに知らせる（notice:new）・消す（notice:clear）。
// DB には残さない。つながっていない人（ログインしていない人）には届かない（2026-12-19 に人間が決めた。FLEET-036・MAP-032・MAP-089・REMOTE-072）。
// 何を・だれに知らせるかは、各コンテキストの出口（notifier）が決める。ここは送るだけ
import type { AuthUser } from '../types/express';
import type { NoticePayload } from '../types';
import { socketServer } from '../socketServer';

export type NoticeRole = AuthUser['role'];

export function sendNotice(roles: readonly NoticeRole[], notice: Omit<NoticePayload, 'at'>) {
  socketServer.sendToRoles(roles, 'notice:new', { ...notice, at: new Date().toISOString() } satisfies NoticePayload);
}

export function clearNotice(roles: readonly NoticeRole[], key: string) {
  socketServer.sendToRoles(roles, 'notice:clear', { key });
}

/** 消すことのない知らせの印（同じ出来事が2回起きても、別の知らせとして並べる） */
export const oneTimeKey = (kind: string, vehicleId?: string) => `${kind}:${vehicleId ?? '-'}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

// auth/outbound/jwtTokens.ts
// トークン（Tokens の実装。JWT）。中身は { sub: 利用者の ID, username, role, sid: ログインの番号, exp: 期限 }
// 期限を過ぎたかは application が時計で決める（AUTH-004）。ここは署名だけを確かめ、期限を過ぎていても中身を返す
import jwt from 'jsonwebtoken';
import type { Role, TokenClaims, Tokens } from '../application/ports';
import { JWT_SECRET } from './authConfig';

interface TokenPayload {
  sub: string; // 利用者の ID
  username: string;
  role: Role;
  sid?: string; // ログインの番号（auth/outbound/inMemoryLoginSessions.ts）
  exp?: number; // 期限（秒）
}

export class JwtTokens implements Tokens {
  issue(claims: TokenClaims & { sid: string; expiresAt: Date }): string {
    return jwt.sign(
      { username: claims.username, role: claims.role, sid: claims.sid, exp: Math.floor(claims.expiresAt.getTime() / 1000) },
      JWT_SECRET,
      { subject: claims.userId },
    );
  }

  read(token: string): (TokenClaims & { expiresAt: Date }) | null {
    try {
      const payload = jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }) as TokenPayload;
      if (!payload.sub || !payload.username || !payload.role || typeof payload.exp !== 'number') return null;
      return { userId: payload.sub, username: payload.username, role: payload.role, sid: payload.sid, expiresAt: new Date(payload.exp * 1000) };
    } catch {
      return null;
    }
  }
}

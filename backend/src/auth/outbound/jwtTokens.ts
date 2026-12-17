// auth/outbound/jwtTokens.ts
// トークン（Tokens の実装。JWT）。中身は { sub: 利用者の ID, username, role, sid: ログインの番号 }
import jwt from 'jsonwebtoken';
import type { Role, TokenClaims, Tokens } from '../application/ports';
import { JWT_SECRET } from './authConfig';

interface TokenPayload {
  sub: string; // 利用者の ID
  username: string;
  role: Role;
  sid?: string; // ログインの番号（auth/outbound/inMemoryLoginSessions.ts）
}

export class JwtTokens implements Tokens {
  issue(claims: TokenClaims & { sid: string }, opts: { expiresInSeconds: number }): string {
    return jwt.sign({ username: claims.username, role: claims.role, sid: claims.sid }, JWT_SECRET, {
      subject: claims.userId,
      expiresIn: opts.expiresInSeconds,
    });
  }

  read(token: string): TokenClaims | null {
    try {
      const payload = jwt.verify(token, JWT_SECRET) as TokenPayload;
      if (!payload.sub || !payload.username || !payload.role) return null;
      return { userId: payload.sub, username: payload.username, role: payload.role, sid: payload.sid };
    } catch {
      return null;
    }
  }
}

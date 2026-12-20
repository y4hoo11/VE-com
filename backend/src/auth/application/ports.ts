// auth/application/ports.ts
// 認証の application が外を呼ぶ口（ポート）。実装は auth/outbound/、組み立ては main/auth.ts（docs/architecture.md の 11・12章）。
// 認証は汎用のコンテキストなので、DDD を重く当てはめない（10章）：domain は作らず、利用者の値のルールは application の userInput.ts に置く

/** 役割。名前は Prisma の enum Role と同じ文字列（auth/outbound/roles.test.ts で一致を確かめる） */
export type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER';

/** 認証したあとの利用者（HTTP の req.user・Socket.IO の利用者） */
export interface AuthUser {
  id: string;
  username: string;
  role: Role;
}

/** 画面に返す利用者の項目（パスワードのハッシュは返さない） */
export interface PublicUser {
  id: string;
  username: string;
  email: string;
  role: Role;
  createdAt: Date;
}

export interface UserChange {
  username?: string;
  email?: string;
  role?: Role;
  passwordHash?: string;
}

/** ユーザー名・メールアドレスが、ほかの利用者とかぶった */
export type DuplicateField = 'username' | 'email';
export type UserWriteResult = { kind: 'done'; user: PublicUser } | { kind: 'duplicate'; field: DuplicateField };

/** 利用者を読み書きする口（users） */
export interface Users {
  /** ログインに使う：ユーザー名で探し、パスワードのハッシュも返す */
  findCredentialsByUsername(username: string): Promise<(AuthUser & { passwordHash: string }) | null>;
  findCredentialsById(id: string): Promise<(AuthUser & { passwordHash: string }) | null>;
  /** 認証に使う：今も DB にいるか、最新のユーザー名・役割 */
  findAuthUser(id: string): Promise<AuthUser | null>;
  findPublic(id: string): Promise<PublicUser | null>;
  findRole(id: string): Promise<Role | null>;
  /** 登録した順 */
  list(): Promise<PublicUser[]>;
  adminIds(): Promise<string[]>;
  create(data: { username: string; email: string; role: Role; passwordHash: string }): Promise<UserWriteResult>;
  update(id: string, change: UserChange): Promise<UserWriteResult>;
  setPasswordHash(id: string, passwordHash: string): Promise<void>;
  delete(id: string): Promise<void>;
  /**
   * 管理者の数を確かめてから削除・役割の変更をする間、ほかの同じ操作を待たせる（AUTH-029）。
   * work に渡す users は、同じトランザクションの中で読み書きする。work が終わるとトランザクションを確定する
   */
  withAdminsLocked<T>(work: (users: Users) => Promise<T>): Promise<T>;
}

/** パスワードのハッシュ */
export interface Passwords {
  hash(password: string): Promise<string>;
  /** 照合する。hash が無い（利用者がいない）ときも、同じ時間をかけて false を返す */
  matches(password: string, hash: string | null): Promise<boolean>;
}

/** トークンの中身 */
export interface TokenClaims {
  userId: string;
  username: string;
  role: Role;
  /** ログインの番号（後からログインすると、前の番号は無効になる） */
  sid?: string;
}

/** トークン（JWT）を出す・読む口 */
export interface Tokens {
  /** expiresAt を過ぎたら、ログインの期限切れとして断る（ログインが有効な時間。AUTH-001・004・007。期限を過ぎたかは application が時計で決める） */
  issue(claims: TokenClaims & { sid: string; expiresAt: Date }): string;
  /** 署名が正しければ中身と期限を返す（期限を過ぎていても返す）。不正なら null */
  read(token: string): (TokenClaims & { expiresAt: Date }) | null;
}

/**
 * そのトークンのログインの番号が、今のログインのものか。
 *   current  … 今のログイン
 *   replaced … 後から別の端末でログインされた（前の端末のトークン。AUTH-010）
 *   unknown  … 覚えていない。番号はメモリにだけ持つので、運行管理システムを再起動する前のログイン（AUTH-012）
 *   passwordChanged … パスワードが変わる前のログイン（本人が変えたときの、変えた端末のほかのログイン。AUTH-030。管理者が設定し直したときの、その人のログイン。AUTH-040）
 */
export type SessionState = 'current' | 'replaced' | 'unknown' | 'passwordChanged';

/** ログインの番号（同時にログインできるのは1端末だけ。サーバーのメモリに持つ） */
export interface LoginSessions {
  /** ログインした：新しい番号を作り、これまでのログインを無効にする */
  start(userId: string): string;
  check(userId: string, sid: string | undefined): SessionState;
  /**
   * パスワードが変わった：それより前のログインを使えなくする。
   * keepCurrent が true なら、今のログイン（パスワードを変えた端末）だけは続ける（AUTH-030）。false なら今のログインも使えなくする（AUTH-040）
   */
  passwordChanged(userId: string, opts: { keepCurrent: boolean }): void;
}

/** 画面への知らせ（Socket.IO） */
export interface AuthNotifier {
  /** 利用者の一覧が変わった */
  usersChanged(): void;
  /** 前の端末に知らせてから切る（後から別の端末でログインした） */
  replaceSession(userId: string): void;
  /** その利用者のリアルタイム接続を切る（削除・役割の変更のあと。画面は最新の役割で再接続する） */
  disconnectUser(userId: string): void;
  /** パスワードが変わったので、その利用者の端末に知らせてから切る（AUTH-040。画面はログインの画面に戻り、理由を出す） */
  passwordChanged(userId: string): void;
}

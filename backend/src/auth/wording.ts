// auth/wording.ts
// 【仮置き】認証の言葉の表。application はコードで返し、ここで今までと同じ日本語の文にする（HTTP の応答）。
// frontend で文にする形へ移すのは、応答の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import type { DuplicateField } from './application/ports';
import type { UserRefusal } from './application/manageUsers';
import { PASSWORD_MAX, PASSWORD_MIN, USERNAME_MAX } from './application/userInput';

export const LOGIN_MESSAGES = {
  INPUT_REQUIRED: { status: 400, message: 'ユーザー名とパスワードを入力してください' },
  BAD_CREDENTIALS: { status: 401, message: 'ユーザー名またはパスワードが違います' },
  DRIVING_ELSEWHERE: {
    status: 409,
    message: 'このアカウントは別の端末で手動操縦中のため、いまはログインできません。操縦を終えてからログインしてください',
  },
  failed: 'ログイン処理に失敗しました',
};

export const USER_REFUSALS: Record<UserRefusal, { status: number; error: string }> = {
  INVALID_USERNAME: { status: 400, error: `ユーザー名は空白なしの 1〜${USERNAME_MAX} 文字にしてください` },
  INVALID_EMAIL: { status: 400, error: 'メールアドレスの形が正しくありません' },
  INVALID_ROLE: { status: 400, error: '権限の指定が正しくありません' },
  INVALID_PASSWORD: { status: 400, error: `パスワードは ${PASSWORD_MIN}〜${PASSWORD_MAX} 文字にしてください` },
  USER_NOT_FOUND: { status: 404, error: 'ユーザーが見つかりません' },
  OWN_ROLE: { status: 409, error: '自分の権限は変更できません（ほかの管理者に変更してもらってください）' },
  LAST_ADMIN_ROLE: { status: 409, error: '管理者が1人もいなくなるため、権限を変更できません' },
  LAST_ADMIN_DELETE: { status: 409, error: '管理者が1人もいなくなるため、削除できません' },
  DELETE_SELF: { status: 409, error: '自分自身は削除できません' },
  CURRENT_PASSWORD_REQUIRED: { status: 400, error: '今のパスワードを入力してください' },
  SAME_PASSWORD: { status: 400, error: '新しいパスワードが今のパスワードと同じです' },
  WRONG_CURRENT_PASSWORD: { status: 400, error: '今のパスワードが違います' },
};

/** 自分の情報・パスワードの変更で、本人が見つからないとき（ログインが切れたのと同じ扱い） */
export const ME_NOT_FOUND = { status: 401, error: 'ユーザーが見つかりません' };

export const DUPLICATE_MESSAGES: Record<DuplicateField, string> = {
  email: 'そのメールアドレスはすでに使われています',
  username: 'そのユーザー名はすでに使われています',
};

/** 想定外の失敗（500）の文と、開発者向けの記録の見出し */
export const USER_HTTP_FAILURES = {
  list: { error: 'ユーザー一覧の取得に失敗しました', log: 'ユーザー一覧の取得エラー:' },
  create: { error: 'ユーザーの追加に失敗しました', log: 'ユーザーの追加エラー:' },
  update: { error: 'ユーザーの更新に失敗しました', log: 'ユーザーの更新エラー:' },
  remove: { error: 'ユーザーの削除に失敗しました', log: 'ユーザーの削除エラー:' },
  me: { error: 'ユーザー情報の取得に失敗しました', log: 'ユーザー情報の取得エラー:' },
  password: { error: 'パスワードの変更に失敗しました', log: 'パスワードの変更エラー:' },
};

/** ログインが無効になった理由を、作業者に知らせる文（AUTH-004・010・012・030・040）。ほかの理由（偽のトークン・削除された利用者）は知らせの文を出さない */
export const SESSION_NOTICES = {
  EXPIRED: 'ログインの有効期限が切れました。もう一度ログインしてください',
  REPLACED: '別の端末でログインされたため、この端末はログアウトしました',
  RESTARTED: '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください',
  PASSWORD_CHANGED: 'パスワードが変わったため、この端末はログアウトしました。新しいパスワードでログインしてください',
} as const;

/** 初期データを入れるコマンドが出して止まる文（AUTH-013） */
export const SEED_MESSAGES = {
  ADMIN_PASSWORD_REQUIRED: '初期の管理者のパスワードを SEED_ADMIN_PASSWORD で指定してください。',
};

export const AUTH_MIDDLEWARE_MESSAGES = {
  noToken: 'ログインが必要です',
  invalidToken: 'ログインの有効期限が切れたか、無効なトークンです',
  failed: '認証の確認に失敗しました',
  forbidden: 'この操作を行う権限がありません',
};

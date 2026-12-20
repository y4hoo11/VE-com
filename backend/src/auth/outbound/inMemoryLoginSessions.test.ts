// ログインの番号（メモリに持つ）の単体テスト。どのログインを、どの理由で使えなくするか
import { expect, test } from 'vitest';
import { InMemoryLoginSessions } from './inMemoryLoginSessions';

test('後からログインすると、前のログインは別の端末でログインされたとして使えなくなる。覚えていない利用者は再起動の前のログインとみなす', () => {
  const sessions = new InMemoryLoginSessions();
  const a = sessions.start('tanaka');
  const b = sessions.start('tanaka');
  expect(sessions.check('tanaka', b)).toBe('current');
  expect(sessions.check('tanaka', a)).toBe('replaced');
  expect(sessions.check('suzuki', 'x')).toBe('unknown');
});

test('AUTH-030 自分でパスワードを変えたら、変えた端末のログインは続け、それより前のほかのログインはパスワードが変わったとして使えなくする', () => {
  const sessions = new InMemoryLoginSessions();
  const terminalB = sessions.start('tanaka');
  const terminalA = sessions.start('tanaka');

  sessions.passwordChanged('tanaka', { keepCurrent: true });

  expect(sessions.check('tanaka', terminalA)).toBe('current');
  expect(sessions.check('tanaka', terminalB)).toBe('passwordChanged');
  expect(sessions.check('tanaka', undefined)).toBe('passwordChanged');
  // そのあと別の端末で新しいパスワードでログインしたら、端末Aは別の端末でログインされたとして使えなくなる
  const terminalC = sessions.start('tanaka');
  expect(sessions.check('tanaka', terminalC)).toBe('current');
  expect(sessions.check('tanaka', terminalA)).toBe('replaced');
  expect(sessions.check('tanaka', terminalB)).toBe('passwordChanged');
});

test('AUTH-040 管理者がパスワードを設定し直したら、ログイン中の端末のログインも使えなくする。新しいパスワードでログインし直せる', () => {
  const sessions = new InMemoryLoginSessions();
  const terminalB = sessions.start('suzuki');

  sessions.passwordChanged('suzuki', { keepCurrent: false });

  expect(sessions.check('suzuki', terminalB)).toBe('passwordChanged');
  const again = sessions.start('suzuki');
  expect(sessions.check('suzuki', again)).toBe('current');
  expect(sessions.check('suzuki', terminalB)).toBe('passwordChanged');
});

test('ほかの利用者のログインには影響しない', () => {
  const sessions = new InMemoryLoginSessions();
  const sato = sessions.start('sato');
  sessions.start('suzuki');
  sessions.passwordChanged('suzuki', { keepCurrent: false });
  expect(sessions.check('sato', sato)).toBe('current');
});

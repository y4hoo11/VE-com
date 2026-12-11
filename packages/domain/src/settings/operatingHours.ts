// settings/operatingHours.ts
// 設定「稼働時間帯（走行を許可する時間）」の値の読み方（SETTINGS-105・106）。何にも依存しない。
// 値は「終日」か、「08:00〜18:00」のような時刻の幅。始まりの時刻は幅の中、終わりの時刻は幅の外（08:00〜18:00 なら 17:59 まで割り当てられる）。
// 始まりが終わりより遅ければ、日付をまたぐ幅（22:00〜06:00 なら 23:00 も 05:00 も中）。始まりと終わりが同じ時刻は受け付けない（2026-12-11 に決めた）
// 区切りは「〜」（波ダッシュ）のほか、全角の「～」・半角の「~」「-」も受け付ける（日本語入力で出る字が環境で違うため）

export const ALL_DAY = '終日';

export type OperatingHours = { allDay: true } | { allDay: false; start: number; end: number; text: string };

/** 値が形に合わないときの理由（文は backend の settings/wording.ts と frontend の shared/store/settingValue.ts） */
export type OperatingHoursRefusal = 'INVALID_OPERATING_HOURS' | 'SAME_OPERATING_HOURS';

const RANGE_RE = /^(\d{2}):(\d{2})\s*[〜～~-]\s*(\d{2}):(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/** 値を読む。形に合わなければ理由を返す（前後の空白は取ってから渡す） */
export function parseOperatingHours(raw: string): OperatingHours | { refusal: OperatingHoursRefusal } {
  if (raw === ALL_DAY) return { allDay: true };
  const m = RANGE_RE.exec(raw);
  if (!m) return { refusal: 'INVALID_OPERATING_HOURS' };
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return { refusal: 'INVALID_OPERATING_HOURS' };
  const start = h1 * 60 + m1;
  const end = h2 * 60 + m2;
  if (start === end) return { refusal: 'SAME_OPERATING_HOURS' };
  return { allDay: false, start, end, text: `${clock(start)}〜${clock(end)}` };
}

/** 保存されている値を読む（保存されていない・形に合わない値は「終日」。運行を止めないため） */
export function operatingHoursOf(stored: string | undefined): OperatingHours {
  if (stored === undefined) return { allDay: true };
  const r = parseOperatingHours(stored.trim());
  return 'refusal' in r ? { allDay: true } : r;
}

/** その時刻（運行管理システムの時計の時差で読む）が、稼働時間帯の中か */
export function isWithinOperatingHours(hours: OperatingHours, now: Date): boolean {
  if (hours.allDay) return true;
  const t = now.getHours() * 60 + now.getMinutes();
  return hours.start < hours.end ? t >= hours.start && t < hours.end : t >= hours.start || t < hours.end;
}

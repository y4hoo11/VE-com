// map/wording.ts
// 【仮置き】地図の言葉の表。application はコードで返し、ここで文にする（HTTP の応答。docs/architecture.md の 11章）
import type { MarkerEditRefusal } from './application/markerEditing';

/** マーカーの位置を直すのを断るときの状態コードと文（MAP-069 の文は 2026-12-09 に AI が決めた） */
export function markerRefusal(reason: MarkerEditRefusal, markerId?: number): { status: number; error: string } {
  switch (reason) {
    case 'INVALID_ID':
      return { status: 400, error: 'マーカーの番号は 0〜49 の整数で入力してください' };
    case 'DUPLICATE_ID':
      return { status: 409, error: `マーカー ${markerId} は、この地図にすでにあります` };
    case 'INVALID_MOUNT':
      return { status: 400, error: '貼り方は「壁」か「床」を選んでください' };
    case 'INVALID_POSITION':
      return { status: 400, error: 'マーカーの位置を入力してください' };
    case 'OUTSIDE_MAP':
      return { status: 400, error: 'マーカーの位置が地図の外です' };
    case 'FAR_FROM_WALL':
      return { status: 400, error: '壁に貼るマーカーは、地図の壁から 0.3 m 以内に置いてください' };
    case 'INVALID_HEIGHT':
      return { status: 400, error: '下辺の高さは 0.05〜1.875 m の範囲で入力してください' };
    case 'INVALID_YAW':
      return { status: 400, error: '向きは -180〜180 度の範囲で入力してください' };
    case 'MAP_NOT_FOUND':
      return { status: 404, error: '地図が見つかりません' };
    case 'MARKER_NOT_FOUND':
      return { status: 404, error: `マーカー ${markerId} は、この地図にありません` };
    case 'STALE':
      return { status: 409, error: 'ほかの管理者がこの地図のマーカーの位置を直しました。表示を新しくしてから、もう一度直してください' };
  }
}

export const MARKER_HTTP_FAILURES = {
  list: { error: 'マーカーの位置を読めませんでした', log: 'マーカーの位置の読み取りが失敗した' },
  edit: { error: 'マーカーの位置を直せませんでした', log: 'マーカーの位置の変更が失敗した' },
};

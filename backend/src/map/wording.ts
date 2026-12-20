// map/wording.ts
// 【仮置き】地図の言葉の表。application はコードで返し、ここで文にする（HTTP の応答。docs/architecture.md の 11章）
import type { MarkerEditRefusal } from './application/markerEditing';
import type { WaypointEditRefusal } from './application/waypointEditing';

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

/** 地点を直すのを断るときの状態コードと文（文は 2026-12-07 の案のまま、2026-12-11 に決めた。spec/map/waypoint-editing.feature） */
export function waypointRefusal(r: WaypointEditRefusal): { status: number; error: string } {
  switch (r.refusal) {
    case 'NAME_REQUIRED':
      return { status: 400, error: '地点の名前を入力してください' };
    case 'NAME_TOO_LONG':
      return { status: 400, error: '地点の名前・別名は64文字までにしてください' };
    case 'DUPLICATE_OTHER':
      return { status: 409, error: `「${r.word}」は、地点 ${r.owner} の名前・別名と重なっています` };
    case 'DUPLICATE_SELF':
      return { status: 400, error: `「${r.word}」は、この地点の名前・別名と重なっています` };
    case 'INVALID_POSITION':
      return { status: 400, error: '地点の位置を地図の上で選んでください' };
    case 'OUTSIDE_MAP':
      return { status: 400, error: 'その位置は地図の外です。地図の中を選んでください' };
    case 'TOO_CLOSE_TO_WALL':
      return { status: 400, error: 'その位置は壁や障害物に近すぎます。車両が通れる場所を選んでください' };
    case 'UNKNOWN_AREA':
      return { status: 400, error: 'その位置は地図で分からない場所です。車両が通れる場所を選んでください' };
    case 'INVALID_THETA':
      return { status: 400, error: '向きは -180〜180 度の範囲で入力してください' };
    case 'MAP_NOT_FOUND':
      return { status: 404, error: '地図が見つかりません' };
    case 'WAYPOINT_NOT_FOUND':
      return { status: 404, error: `地点 ${r.name} は、この地図にありません` };
    case 'STALE':
      return { status: 409, error: 'ほかの管理者が先に地点を直しました。読み直してから直してください' };
    case 'USED_BY_TASKS':
      return {
        status: 409,
        error: `この地点はタスク（${r.tasks.map((t) => t.title).join('、')}）が使っているので、変えられません。タスクが終わるか、タスクを取り消すか中止してから変えてください`,
      };
  }
}

/** 設定を読めず、使う地図を車両に送れなかったときに、管理者に知らせる文（MAP-032） */
export const ACTIVE_MAP_NOT_SENT = '設定を読み込めなかったため、使用地図を車両に送れませんでした。';

export const WAYPOINT_HTTP_FAILURES = {
  list: { error: '地点を読めませんでした', log: '地点の読み取りが失敗した' },
  edit: { error: '地点を直せませんでした', log: '地点の変更が失敗した' },
};

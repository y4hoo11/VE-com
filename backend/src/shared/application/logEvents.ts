// shared/application/logEvents.ts
// 開発者向けの記録の出来事の種類（event）の一覧（docs/architecture.md の 11.5）。
// 同じ出来事は、どこで書いても同じ種類にする。あとから、この名前で絞り込む。
// 同じ警告・異常の繰り返しは、記録の書き先が1分ごとにまとめる（種類はそのまま。detail.repeated に回数）
// 車両の記録にも残す出来事は、車両の記録と同じコードにする（EMERGENCY_REPORTED・WEB_ESTOP・TASK_ASSIGNED・AUTO_ASSIGN_FAILED・COMMAND_SENT）
export const LOG_EVENTS = [
  // ---- 起動・設定 ----
  'SERVER_STARTED', // 運行管理システムが起動し、受け付けを始めた
  'CONFIG_MISSING', // 環境変数などの設定が足りない
  'WATCHER_STARTED', // 見回り（通信断の検知・自動割り当てなど）を始めた
  'LOG_FILES_DELETED', // 保存期間を過ぎた記録のファイルを消した
  'LOG_FILES_DELETE_FAILED', // 記録のファイルを消せなかった
  'VEHICLE_LOGS_DELETED', // 保存期間を過ぎた車両の記録を消した（SETTINGS-103）
  'VEHICLE_LOGS_DELETE_FAILED', // 保存期間を過ぎた車両の記録を消せなかった

  // ---- DB ----
  'DB_UNREACHABLE', // DB につながらない（状態の確認で分かった）

  // ---- 車両とのやりとりの中継（MQTT） ----
  'MQTT_CONNECTED', // 中継につながった
  'MQTT_CONNECT_FAILED', // 中継につながらない（つなぎ直しは続ける）
  'MQTT_SUBSCRIBED', // 車両からの知らせの購読を始めた
  'MQTT_SUBSCRIBE_FAILED', // 購読できなかった
  'MQTT_MESSAGE_FAILED', // 車両からの知らせの処理が失敗した（壊れた JSON を含む）
  'MQTT_MESSAGE_TIMEOUT', // 車両からの知らせの処理が時間切れになった（止めずに次へ進んだ）
  'COMMAND_SENT', // 車両へ命令を送った
  'MAP_PUBLISHED', // 使う地図を全車両へ配った
  'MARKERS_PUBLISHED', // 地図のマーカーの位置の一覧を全車両へ送った（MAP-073）
  'WAYPOINTS_PUBLISHED', // 地図の地点の一覧を全車両へ送った（MAP-052）
  'DRIVING_LIMITS_PUBLISHED', // 最高速度と障害物の距離を全車両へ送った（SETTINGS-064・108）
  'DRIVING_LIMITS_READ_FAILED', // 最高速度と障害物の距離を設定から読めず、送れなかった

  // ---- 画面とのやりとり（Socket.IO・HTTP） ----
  'SOCKET_CONNECTED', // 画面がつながった
  'SOCKET_DISCONNECTED', // 画面が切れた
  'SOCKET_AUTH_FAILED', // 画面の認証で、思わぬ失敗が起きた
  'SOCKET_REQUEST_FAILED', // 画面からの命令の処理が、思わぬ失敗で終わった
  'HTTP_REQUEST_FAILED', // API の処理が、思わぬ失敗で終わった（500 を返した）
  'AUTH_CHECK_FAILED', // API の認証の確かめで、思わぬ失敗が起きた

  // ---- 安全 ----
  'EMERGENCY_REPORTED', // 車両が緊急停止を知らせてきた
  'EMERGENCY_FROM_UNKNOWN_VEHICLE', // 登録されていない車両から緊急停止が届いた
  'WEB_ESTOP', // 画面から緊急停止を受けた
  'ESTOP_UNDELIVERED', // 緊急停止の命令から 1000 ミリ秒たっても異常停止中にならないので、送り直しを始めた（FLEET-036）
  'ESTOP_DELIVERED', // 送り直していた緊急停止が届いて、異常停止中になった（FLEET-037）
  'ESTOP_RETRY_CHECK_FAILED', // 緊急停止の送り直しの見回り（または届いたあとの記録・知らせ）が失敗した

  // ---- 車両の状態監視 ----
  'OFFLINE_CHECK_FAILED', // 通信断の見回りが失敗した

  // ---- 運行管理 ----
  'TASK_ASSIGNED', // タスクを車両に割り当てた
  'TASK_PROGRESS_IGNORED', // 担当でない車両からの進捗を無視した
  'TASK_PROGRESS_UNKNOWN', // 状態が入っていない・知らない値・前に戻る状態の進捗を無視した（DISPATCH-078）
  'TASK_ACK_TIMEOUT', // 車両の受け取りが確かめられず、タスクを割り当て待ちに戻した（DISPATCH-027）
  'TASK_PROGRESS_AFTER_RETURN', // 割り当て待ちに戻したタスクを車両が進めていたので、緊急停止をかけた（DISPATCH-028）
  'TASK_ABORT_NOT_ACKNOWLEDGED', // 中止の命令から 5000 ミリ秒、車両の受け取りが確かめられない（DISPATCH-040）
  'TASK_PROGRESS_AFTER_ABORT', // 取り消した・手で終えたタスクを車両が進めていたので、緊急停止をかけた（DISPATCH-041・107）
  'TASK_ACK_CHECK_FAILED', // 命令の受け取りの見回りが失敗した
  'AUTO_ASSIGN_FAILED', // 自動割り当てが失敗した
  'VEHICLE_LOG_WRITE_FAILED', // 車両の記録を書けなかった

  // ---- 地図 ----
  'MAP_ID_INVALID', // 使う地図の名前が正しくない
  'MAP_READ_FAILED', // 使う地図を読めなかった
  'MAP_FILE_UNREADABLE', // 地図の設定・画像のファイルを読めなかった（マーカーの位置を直すときに、地図の外・壁からの距離を確かめられない）
  'WAYPOINTS_LOADED', // 地点のファイルを読んだ
  'WAYPOINTS_READ_FAILED', // 地点のファイルを読めなかった
  'WAYPOINTS_RELOADED', // 起動のときに読めなかった DB の地点を、あとから読めた（MAP-103）
  'MAP_SWITCH_UNKNOWN', // 車両から、知らない種類の地図の切り替えの知らせが届いた。車両の記録には残さない（MAP-037）
  'MAP_SWITCH_FROM_UNKNOWN_VEHICLE', // 登録されていない車両から、地図の切り替えの知らせが届いた。車両の記録には残さない（MAP-014）

  // ---- 遠隔操作（一時停止の見回り） ----
  'PAUSE_TOO_LONG', // 一時停止を送ってから 10 分たっても再開を送っていない（REMOTE-072）
  'PAUSE_CHECK_FAILED', // 一時停止の見回りが失敗した
] as const;

export type LogEvent = (typeof LOG_EVENTS)[number];

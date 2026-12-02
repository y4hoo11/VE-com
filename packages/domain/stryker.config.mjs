// domain の変異テスト（StrykerJS。docs/architecture.md の 14・15・17章）。Linux（CI か Docker）で回す: npm run test:mutation -w @ve-con/domain
// domain は、今はまだ結果を知らせるだけ（break: null）。下限は点数を見てから決める（入れるかは人間に聞く。17章）。
//   - dispatch/assignment.ts … 割り当ての決め方（backend の autoDispatchPlan.ts から移した）
//   - dispatch/task.ts・vehicle.ts … 取り消しの判断、取り消し・手で終わらせたあとに車両を待機中に戻すか
//   - dispatch/lifecycle.ts … 編集・状態の手動の変更・再発行・車両からの進捗のルール、優先度の丸め
//   - safety/emergency.ts … 緊急停止の原因の分類・ラッチと解除・記録からの読み直し（backend の safety/emergencyState.ts から移した）
//   - fleet-monitoring/vehicleCopy.ts・vehicleRegistration.ts … 車両の状態の写しの更新規則・通信の途切れ・登録の値
//   - remote-operation/manualDrive.ts・vehicleCommand.ts … 手動操縦の占有・速さ・タイムアウト、単発の命令
//   - settings/settingItems.ts・validation.ts・approvals.ts … 設定項目の一覧・値のチェック・承認の数と申請のルール（backend の settings/changeRequestController.ts から移した）
//   - map/mapId.ts・waypoints.ts … 地図の名前、地点の読み方と引き方（backend の map/activeMap.ts・waypointService.ts から移した）
// 使うテストは src の単体テスト（vitest。設定ファイルは無く、既定の *.test.ts）。
// StrykerJS は backend の devDependencies（ルートの node_modules に入る）を使う。版の固定は backend/package.json
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: [
    'src/dispatch/assignment.ts',
    'src/dispatch/task.ts',
    'src/dispatch/vehicle.ts',
    'src/dispatch/lifecycle.ts',
    'src/safety/emergency.ts',
    'src/fleet-monitoring/vehicleCopy.ts',
    'src/fleet-monitoring/vehicleRegistration.ts',
    'src/remote-operation/manualDrive.ts',
    'src/remote-operation/vehicleCommand.ts',
    'src/settings/settingItems.ts',
    'src/settings/validation.ts',
    'src/settings/approvals.ts',
    'src/map/mapId.ts',
    'src/map/waypoints.ts',
  ],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  // 最初は知らせるだけ。数字を見てから下限を決める（15章の 7）
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
};

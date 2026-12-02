// domain の変異テスト（StrykerJS。docs/architecture.md の 14・15・17章）。Linux（CI か Docker）で回す: npm run test:mutation -w @ve-con/domain
// domain は、今はまだ結果を知らせるだけ（break: null）。下限は点数を見てから決める（入れるかは人間に聞く。17章）。
//   - dispatch/assignment.ts … 割り当ての決め方（backend の autoDispatchPlan.ts から移した）
//   - dispatch/task.ts・vehicle.ts … 取り消しの判断、取り消し・手で終わらせたあとに車両を待機中に戻すか
//   - dispatch/lifecycle.ts … 編集・状態の手動の変更・再発行・車両からの進捗のルール、優先度の丸め
// 使うテストは src の単体テスト（vitest。設定ファイルは無く、既定の *.test.ts）。
// StrykerJS は backend の devDependencies（ルートの node_modules に入る）を使う。版の固定は backend/package.json
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/dispatch/assignment.ts', 'src/dispatch/task.ts', 'src/dispatch/vehicle.ts', 'src/dispatch/lifecycle.ts'],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  // 最初は知らせるだけ。数字を見てから下限を決める（15章の 7）
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
};

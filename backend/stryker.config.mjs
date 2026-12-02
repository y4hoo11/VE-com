// 変異テスト（StrykerJS。docs/architecture.md の 14・15・17章）。Linux（CI か Docker）で回す: npm run test:mutation -w backend
// 対象は、シナリオが @done になった部分から少しずつ広げる。
//   - autoDispatchPlan.ts … 割り当ての決め方（domain にあたる。厳しく見る）
//   - dispatchService.ts・taskProgressService.ts・taskController.ts … application にあたる（知らせるだけ）
//     taskController.ts はファイルごと。行番号で絞ると、ファイルを直したときに範囲が黙ってずれるため（テストの無い処理は「テストが通らない」に出る）
// 本物の DB を使うテスト（*.db.test.ts）は使わない（vitest.config.ts の設定のまま）
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: [
    'src/services/autoDispatchPlan.ts',
    'src/services/dispatchService.ts',
    'src/services/taskProgressService.ts',
    'src/controllers/taskController.ts',
  ],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  // 最初は知らせるだけ。数字を見てから下限を決める（15章の 7）
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
};

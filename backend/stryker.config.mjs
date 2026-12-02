// 変異テスト（StrykerJS。docs/architecture.md の 14・15・17章）。Linux（CI か Docker）で回す: npm run test:mutation -w backend
// 対象は、シナリオが @done になった部分の domain から少しずつ広げる。
//   - autoDispatchPlan.ts … 割り当ての決め方（domain にあたる。厳しく見る）。使うテストは src の単体テスト（vitest.config.ts）
// application にあたるところ（dispatchService.ts・taskProgressService.ts・taskController.ts）は、今は対象にしない。
//   これらはシナリオのテスト（test/scenarios。本物の DB とブローカーを Testcontainers で立て、backend を丸ごと動かす）で確かめている。
//   変異ごとにそれを回すと重く、同時に起きる操作のテストは時間のずれで順番を起こしているので、変異の判定がぶれる。
//   層に分けて application をポートを偽物に差し替えて単体テストできるようになったら（11章）、その単体テストで対象に戻す
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/dispatch/autoDispatchPlan.ts'],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  // 最初は知らせるだけ。数字を見てから下限を決める（15章の 7）
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
};

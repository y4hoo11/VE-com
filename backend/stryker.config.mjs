// 変異テスト（StrykerJS。docs/architecture.md の 14・15・17章）。Linux（CI か Docker）で回す: npm run test:mutation -w backend
// 割り当ての決め方（domain）は packages/domain に移したので、domain の変異テストは packages/domain/stryker.config.mjs（npm run test:mutation -w @ve-con/domain）。
// ここは application（ユースケース）。ポートを偽物に差し替えた単体テスト（src/dispatch/application/*.test.ts）で調べる。
//   application は結果を知らせるだけにする（しきい値で止めない。17章）。
// シナリオのテスト（test/scenarios。本物の DB とブローカー）は、変異ごとに回すと重いので使わない。
// 運行管理（dispatch）は全部層に分けたので、application のユースケースを全部対象にする（ポート・イベントの型を除く）。ほかのコンテキストは、層に分けたら足す
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/dispatch/application/*.ts', '!src/dispatch/application/*.test.ts', '!src/dispatch/application/*.testing.ts', '!src/dispatch/application/ports.ts', '!src/dispatch/application/events.ts'],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  // 知らせるだけ（15章の 7・17章）
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
};

// domain の依存のチェック（npm run depcruise -w @ve-con/domain）。ルートのルールに加えて、
// 「domain は自分の src の外（ライブラリ・Node の組み込みも含む）に依存しない」を止める（docs/architecture.md の 11章）
module.exports = {
  forbidden: [
    ...require('../../dependency-cruiser.rules.cjs'),
    {
      name: 'domain-package-depends-on-nothing',
      comment: 'domain は何にも依存しない（DB・通信・画面・時計・ファイル・ライブラリに触らない）',
      severity: 'error',
      from: { path: '^src/' },
      to: { pathNot: '^src/' },
    },
  ],
  options: {
    exclude: { path: '\\.test\\.ts$' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};

// frontend の依存のチェック（npm run depcruise -w frontend）。ルールはルートの dependency-cruiser.rules.cjs
// src を対象にする設定（include）がある tsconfig.app.json を使う（docs/architecture.md の 14章）
module.exports = {
  forbidden: require('../dependency-cruiser.rules.cjs'),
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '\\.test\\.tsx?$' },
    tsConfig: { fileName: 'tsconfig.app.json' },
    tsPreCompilationDeps: true,
  },
};

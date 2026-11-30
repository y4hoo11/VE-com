// backend の依存のチェック（npm run depcruise -w backend）。ルールはルートの dependency-cruiser.rules.cjs
module.exports = {
  forbidden: require('../dependency-cruiser.rules.cjs'),
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '\\.test\\.ts$' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};

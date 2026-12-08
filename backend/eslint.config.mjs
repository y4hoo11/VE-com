// backend の書き方のチェック（npm run lint -w backend）。frontend の eslint.config.js と同じ推奨ルールを使い、
// 画面用のルール（React）の代わりに Node の前提にしている
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // 名前の頭に _ を付けた引数・変数は「わざと使っていない」印として許す
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  {
    // 開発者向けの記録は console に直に書かず、記録の口（shared/application/logger.ts）を通す（docs/architecture.md の 11.5）。
    // テスト・scripts・prisma（手で走らせる道具）は対象外
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.testing.ts'],
    rules: {
      'no-console': ['error'],
    },
  },
  {
    // application は時計に直接触らない。今の時刻は時計のポート（shared/application/clock.ts）から読む（docs/architecture.md の 11.1。packages/domain と同じ）
    files: ['src/*/application/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.testing.ts'],
    rules: {
      'no-restricted-properties': ['error', { object: 'Date', property: 'now', message: 'application は時計のポート（Clock）から今の時刻を読む' }],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: 'application は時計のポート（Clock）から今の時刻を読む' },
      ],
    },
  },
]);

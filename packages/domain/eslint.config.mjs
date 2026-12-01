// domain の書き方のチェック（npm run lint -w @ve-con/domain）。backend と同じ推奨ルール。Node や画面の globals は読まない
// domain は時計と乱数に触らない（今の時刻や乱数は、呼ぶ側から引数で渡す。docs/architecture.md の 11章）
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'domain は時計に触らない。今の時刻は引数で受け取る' },
        { object: 'Math', property: 'random', message: 'domain は乱数に触らない。必要なら引数で受け取る' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: 'domain は時計に触らない。今の時刻は引数で受け取る' },
      ],
    },
  },
  {
    // テストの中では、決まった時刻を作るために Date を使ってよい
    files: ['**/*.test.ts'],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-syntax': 'off' },
  },
]);

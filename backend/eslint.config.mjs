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
]);

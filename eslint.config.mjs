import serverConfig from 'eslint-config-nodebb';
import publicConfig from 'eslint-config-nodebb/public';
import commonRules from 'eslint-config-nodebb/common';
import js from '@eslint/js';
import stylisticJs from '@stylistic/eslint-plugin';
import globals from 'globals';
import { defineConfig } from 'eslint/config';

export default defineConfig([
	{
		ignores: ['node_modules/', 'vendor/'],
	},
	...publicConfig,
	...serverConfig,
	{
		// The player runs in its own page, not in NodeBB's client.
		files: ['public/player/**/*.js'],
		languageOptions: {
			sourceType: 'script',
			globals: { ...globals.browser },
		},
	},
	{
		plugins: { js, '@stylistic/js': stylisticJs },
		extends: ['js/recommended'],
		files: ['test/**/*.js'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'commonjs',
			globals: { ...globals.node, ...globals.browser },
		},
		rules: {
			...commonRules,
		},
	},
]);

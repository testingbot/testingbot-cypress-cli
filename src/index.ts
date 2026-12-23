#!/usr/bin/env node

import yargs from 'yargs';
import InitProject from './commands/init';
import RunProject from './commands/run';
import Doctor from './commands/doctor';
import { installProxy } from './utils/proxy';

process.removeAllListeners('warning');

void yargs(process.argv.slice(2))
	.usage('usage: $0 <command>')
	.alias('v', 'version')
	.option('proxy', {
		description:
			'Send all traffic through this HTTP(S) proxy (default: HTTPS_PROXY / HTTP_PROXY, NO_PROXY is honoured)',
		type: 'string',
		nargs: 1,
	})
	.middleware((argv) => {
		try {
			installProxy({ proxy: argv.proxy as string | undefined });
		} catch (err: any) {
			console.error(err.message);
			process.exit(1);
		}
	})
	.command(
		'init',
		'Create a testingbot.json config file',
		(yargs) =>
			yargs
				.usage('usage: $0 init [options]')
				.options({
					p: {
						alias: 'path',
						default: false,
						description:
							'The path where we need to initialize the Cypress+TestingBot config file',
						type: 'string',
					},
					force: {
						default: false,
						description: 'Overwrite an existing testingbot.json',
						type: 'boolean',
					},
				})
				.help('help')
				.wrap(null),
		(argv) => new InitProject(argv).start(),
	)
	.command(
		'run',
		'Run your Cypress tests on TestingBot',
		(yargs) =>
			yargs
				.usage('usage: $0 run [options]')
				.options({
					cf: {
						alias: 'config-file',
						default: 'testingbot.json',
						description: 'The path to the testingbot.json config file',
						type: 'string',
						demand: true,
					},
					group: {
						default: undefined,
						description: 'Group the specs under this name',
						type: 'string',
						nargs: 1,
					},
					headless: {
						default: undefined,
						description: 'Run tests in headless mode on TestingBot (no UI)',
						type: 'boolean',
					},
					parallel: {
						default: undefined,
						description: 'Run tests in parallel on TestingBot',
						type: 'number',
					},
					s: {
						alias: ['specs', 'spec'],
						default: undefined,
						description: 'Runs specific spec file(s). defaults to "all"',
						type: 'string',
					},
					e: {
						alias: 'env',
						describe:
							'Sets environment variables. separate multiple values with a comma',
						type: 'string',
						default: undefined,
					},
					timeout: {
						default: undefined,
						description:
							'Stop the project and fail when it is not finished after this many minutes',
						type: 'number',
						nargs: 1,
					},
					'fail-fast': {
						default: false,
						description: 'Stop the other runs as soon as one fails',
						type: 'boolean',
					},
					json: {
						default: false,
						description:
							'Write the result to stdout as JSON, and the log to stderr',
						type: 'boolean',
					},
					'json-file': {
						default: undefined,
						description: 'Write the result as JSON to this file',
						type: 'string',
						nargs: 1,
					},
					'github-check': {
						default: false,
						description:
							'Show the result as a check on the GitHub commit (needs the TestingBot GitHub App)',
						type: 'boolean',
					},
					r: {
						alias: 'reporter',
						describe:
							'Runs a specific reporter. valid reporters: "json", "junit"',
						type: 'string',
						default: undefined,
					},
					o: {
						alias: 'reporter-options',
						describe: 'Options for a reporter',
						type: 'string',
						default: undefined,
					},
				})
				.check((argv) => {
					if (argv.timeout !== undefined && !((argv.timeout as number) > 0)) {
						throw new Error('--timeout should be a number of minutes above 0');
					}
					return true;
				})
				.help('help')
				.wrap(null),
		(argv) => new RunProject(argv).start(),
	)
	.command(
		'doctor',
		'Check your configuration, credentials and connection',
		(yargs) =>
			yargs
				.usage('usage: $0 doctor [options]')
				.options({
					cf: {
						alias: 'config-file',
						default: 'testingbot.json',
						description: 'The path to the testingbot.json config file',
						type: 'string',
					},
				})
				.help('help')
				.wrap(null),
		(argv) => new Doctor(argv).start(),
	)
	.alias('h', 'help')
	.help('help')
	.demandCommand(1, '')
	.showHelpOnFail(true)
	.wrap(null)
	.parseAsync();

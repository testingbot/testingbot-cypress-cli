import chalk from 'chalk';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ApiError, apiRequest } from '../utils/api';
import Config, { IConfig } from '../utils/config';
import { activeProxyFor, redactProxy } from '../utils/proxy';

interface Arguments {
	[x: string]: unknown;
	cf: string;
}

type Status = 'ok' | 'info' | 'fail';

interface ICheck {
	name: string;
	status: Status;
	detail: string;
}

const CYPRESS_CONFIGS = [
	'cypress.config.js',
	'cypress.config.ts',
	'cypress.config.mjs',
	'cypress.config.cjs',
	'cypress.json',
];

const SYMBOL: Record<Status, string> = {
	ok: chalk.green('✔'),
	info: chalk.blue('ℹ'),
	fail: chalk.red('✖'),
};

/** Checks everything a run depends on, without starting one. */
export default class Doctor {
	constructor(private readonly argv: Arguments) {}

	public async start(): Promise<void> {
		const checks = await this.checks();
		for (const { name, status, detail } of checks) {
			console.log(`${SYMBOL[status]} ${name}: ${detail}`);
		}
		if (checks.some((check) => check.status === 'fail')) {
			process.exitCode = 1;
		}
	}

	private async checks(): Promise<ICheck[]> {
		const proxy = activeProxyFor('https://api.testingbot.com');
		const checks: ICheck[] = [
			{ name: 'Node.js', status: 'ok', detail: process.version },
			{
				name: 'Proxy',
				status: 'info',
				detail: proxy ? redactProxy(proxy) : 'none',
			},
		];

		let config: IConfig;
		try {
			config = await Config.getConfig(this.argv.cf);
		} catch (err: any) {
			checks.push({
				name: 'Config file',
				status: 'fail',
				detail:
					err.code === 'ENOENT'
						? `${this.argv.cf} does not exist, create it with: testingbot-cypress init`
						: `${this.argv.cf}: ${err.message}`,
			});
			return checks;
		}
		const errors = Config.validate(config);
		checks.push(
			errors.length === 0
				? { name: 'Config file', status: 'ok', detail: this.argv.cf }
				: { name: 'Config file', status: 'fail', detail: errors.join('; ') },
		);

		checks.push(this.project(config));
		if (config.run_settings.start_tunnel) {
			checks.push(this.java());
		}
		checks.push(await this.account(config));
		return checks;
	}

	private project(config: IConfig): ICheck {
		const dir = path.resolve(config.run_settings.cypress_project_dir || '.');
		const found = CYPRESS_CONFIGS.find((file) =>
			fs.existsSync(path.join(dir, file)),
		);
		return found
			? { name: 'Cypress project', status: 'ok', detail: path.join(dir, found) }
			: {
					name: 'Cypress project',
					status: 'fail',
					detail: `no cypress.config.* or cypress.json in ${dir}`,
				};
	}

	private java(): ICheck {
		const { error, status, stderr } = spawnSync('java', ['-version'], {
			encoding: 'utf8',
			timeout: 15_000,
		});
		// macOS has a java command that only says that Java is not installed.
		return error || status !== 0
			? {
					name: 'Java',
					status: 'fail',
					detail:
						'not found. TestingBot Tunnel needs it; install Java or set run_settings.start_tunnel to false',
				}
			: { name: 'Java', status: 'ok', detail: stderr.split(/\r?\n/)[0] };
	}

	private async account(config: IConfig): Promise<ICheck> {
		const name = 'TestingBot account';
		if (!config.auth.key || !config.auth.secret) {
			return { name, status: 'fail', detail: 'no key and secret to check' };
		}
		try {
			const user = await apiRequest<{
				plan?: string;
				max_concurrent?: number;
			}>(config, { method: 'GET', path: '/user', timeoutMs: 10_000 });
			const details = [
				'logged in',
				user.plan && `plan ${user.plan}`,
				user.max_concurrent && `${user.max_concurrent} parallel tests`,
			];
			return { name, status: 'ok', detail: details.filter(Boolean).join(', ') };
		} catch (err: any) {
			const denied = err instanceof ApiError && err.status === 401;
			return {
				name,
				status: 'fail',
				detail: denied
					? 'the key or secret is not correct'
					: `could not reach the TestingBot API: ${err.message}`,
			};
		}
	}
}

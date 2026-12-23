import log, { logToStderr } from '../log';
import Archiver from '../utils/archiver';
import Uploader, { IResponse } from '../utils/uploader';
import Poller, { FailFastError, IRun, ITest } from '../utils/poller';
import { ciRepoMetadata } from '../utils/ci-env';
import { publishCiSummary } from '../utils/ci-summary';
import GithubCheck from '../utils/github-check';
import { proxyAgent } from '../utils/proxy';
import { IResult, toRunResult, writeJson } from '../utils/result';
import Config, { IConfig } from '../utils/config';
import Tunnel from '../utils/tunnel';
import ora from 'ora';
import chalk from 'chalk';
import { io } from 'socket.io-client';
import { apiRequest } from '../utils/api';
import Reporter, { IFormatType } from '../utils/reporter';

interface Arguments {
	[x: string]: unknown;
	cf: string | boolean;
	group?: string;
	headless?: boolean;
	parallel?: number;
	e?: string;
	s?: string;
	r?: string;
	o?: string;
	timeout?: number;
	failFast?: boolean;
	json?: boolean;
	jsonFile?: string;
	githubCheck?: boolean;
}

interface ISocketData {
	id: number;
	payload: string;
}

export default class RunProject {
	private archiver: Archiver | undefined = undefined;
	private uploader: Uploader | undefined = undefined;
	private poller: Poller | undefined = undefined;
	private tunnel: Tunnel | undefined = undefined;
	private configFilePath: string | undefined = undefined;
	private config: IConfig | undefined = undefined;
	private projectId: number | undefined = undefined;
	private project: IResponse | undefined = undefined;
	private argv: Arguments;

	constructor(argv: Arguments) {
		if (typeof argv.cf === 'string') {
			this.configFilePath = argv.cf;
		}
		this.argv = argv;
	}

	private shuttingDown = false;
	private githubCheck: GithubCheck | undefined;
	private readonly ci = ciRepoMetadata();

	/**
	 * Stops the remote job, closes the tunnel and exits. Runs on SIGINT/SIGTERM
	 * and on uncaught errors. It used to skip process.exit() when a tunnel was
	 * configured but not (yet) open, and the tunnel was only closed if a handler
	 * happened to be registered by then, so Ctrl-C left READY tunnels behind
	 * that counted against the account's tunnel limit.
	 */
	public async exitHandler(exitCode = 1): Promise<void> {
		if (this.shuttingDown) {
			return;
		}
		this.shuttingDown = true;

		try {
			await this.stopJob();
		} catch (err) {
			log.error(err);
		}

		await this.githubCheck?.finish();

		if (this.tunnel && this.tunnel.isActive()) {
			try {
				await this.tunnel.stop();
			} catch (err: any) {
				log.error(
					chalk.white.bgRed.bold(err && err.message ? err.message : err),
				);
			}
		}

		process.exit(exitCode);
	}

	private async stopJob(): Promise<boolean> {
		if (!this.config) {
			return false;
		}

		if (!this.projectId) {
			return false;
		}

		await apiRequest(this.config, {
			method: 'POST',
			path: `/cypress/${this.projectId}/stop_project`,
			timeoutMs: 10_000,
		});
		return true;
	}

	public errorHandler(err: Error): void {
		log.error(
			chalk.white.bgRed.bold(
				`A fatal error occurred, please report this to testingbot.com`,
			),
		);
		log.error(err);
		void this.exitHandler(1);
	}

	public onReady(): void {
		if (this.config && this.config.run_settings.realTimeLogs) {
			const server =
				this.project?.update_server || 'https://hub.testingbot.com:3031';
			// The API says which channel carries this project's output.
			const room = this.project?.update_key || `cypress_${this.projectId}`;
			const realTime = io(server, {
				// WebSockets do not use the global agent that the proxy installs.
				...(proxyAgent() && { agent: proxyAgent() as unknown as string }),
			});
			// On every connect: after a reconnect the server no longer knows us.
			realTime.on('connect', () => realTime.emit('join', room));
			realTime.on('cypress_data', this.realTimeMessage.bind(this));
			realTime.on('cypress_error', this.realTimeError.bind(this));
		}
	}

	public registerCloseHandlers(): void {
		// 128 + signal number, the usual shell convention.
		process.on('SIGINT', () => void this.exitHandler(130));
		process.on('SIGTERM', () => void this.exitHandler(143));
		process.on('SIGUSR1', () => void this.exitHandler(1));
		process.on('SIGUSR2', () => void this.exitHandler(1));
		process.on('uncaughtException', this.errorHandler.bind(this));
		process.on('unhandledRejection', (reason) =>
			this.errorHandler(
				reason instanceof Error ? reason : new Error(String(reason)),
			),
		);
	}

	private realTimeMessage(message: string): void {
		const data = this.parseSocketData(message);
		if (data) {
			log.info(data.payload);
		}
	}

	private realTimeError(message: string): void {
		const data = this.parseSocketData(message);
		if (data) {
			log.error(chalk.white.bgRed.bold(data.payload));
		}
	}

	/** Live output is a convenience: a malformed message must not end the run. */
	private parseSocketData(message: string): ISocketData | undefined {
		try {
			return JSON.parse(message);
		} catch {
			return undefined;
		}
	}

	private parseSuccess(runs: IRun[]): boolean {
		return runs.length > 0 && runs.every((run) => run.success);
	}

	private parseTestCases(runs: IRun[]): ITest[] {
		return runs
			.map((run) => run.test)
			.filter((testCase): testCase is ITest => !!testCase);
	}

	private applyArgsToConfig(): void {
		if (this.config) {
			if (this.argv.group) {
				this.config.run_settings.build_name = this.argv.group;
			}
			if (this.argv.headless !== undefined) {
				this.config.run_settings.headless = this.argv.headless;
			}
			if (this.argv.parallel) {
				this.config.run_settings.parallel = this.argv.parallel;
			}
			if (this.argv.e) {
				this.config.run_settings.cypressEnv = this.argv.e.split(',');
			}
			if (this.argv.s) {
				this.config.run_settings.cypressSpecs = this.argv.s;
			}
		}
	}

	/** Reports the result everywhere it was asked for, and exits. */
	private async finish(
		result: Pick<IResult, 'outcome' | 'error'>,
	): Promise<never> {
		const buildId = this.poller?.buildId;
		const document: IResult = {
			outcome: result.outcome,
			success: result.outcome === 'passed',
			projectId: this.projectId,
			url: buildId
				? `https://testingbot.com/members/builds/${buildId}`
				: undefined,
			error: result.error,
			ci: Object.keys(this.ci).length > 0 ? this.ci : undefined,
			runs: (this.poller?.lastRuns || []).map(toRunResult),
		};
		let exitCode = document.success ? 0 : 1;

		if (result.error) {
			log.error(chalk.white.bgRed.bold(result.error));
		}
		await publishCiSummary(document, !!this.argv.json);
		try {
			await writeJson(document, {
				stdout: this.argv.json,
				file: this.argv.jsonFile,
			});
		} catch (err: any) {
			// A pipeline that reads the file must not continue without it.
			log.error(
				chalk.white.bgRed.bold(
					`Could not write ${this.argv.jsonFile}: ${err.message}`,
				),
			);
			exitCode = 1;
		}
		process.exit(exitCode);
	}

	public async start(): Promise<void> {
		if (this.argv.json) {
			logToStderr();
		}

		const configFile = this.configFilePath || `testingbot.json`;
		let config: IConfig;
		try {
			config = await Config.getConfig(configFile);
		} catch (err: any) {
			return this.finish({
				outcome: 'error',
				error: `Configuration file problem: ${err.message} for Config File: ${configFile}`,
			});
		}

		const configValidationErrors = Config.validate(config);
		if (configValidationErrors.length > 0) {
			return this.finish({
				outcome: 'error',
				error: `Configuration errors:\n${configValidationErrors.join('\n')}`,
			});
		}

		this.config = config;
		this.applyArgsToConfig();

		this.archiver = new Archiver(this.config, configFile);
		this.uploader = new Uploader(this.config);
		this.poller = new Poller(this.config, this);
		this.tunnel = new Tunnel(this.config);

		// Before the tunnel starts, so Ctrl-C at any point closes it.
		this.registerCloseHandlers();

		if (this.config.run_settings.start_tunnel) {
			const tunnelSpinner = ora('Starting TestingBot Tunnel').start();
			try {
				await this.tunnel.start();
			} catch (err: any) {
				tunnelSpinner.fail('TestingBot Tunnel did not start');
				await this.tunnel.stop();
				return this.finish({ outcome: 'error', error: err.message });
			}
			tunnelSpinner.succeed('TestingBot Tunnel Ready');
		}

		const result = await this.execute(config);

		await this.githubCheck?.finish();
		await this.tunnel.stop();
		await this.saveReport(config);
		return this.finish(result);
	}

	/** Uploads the project and waits for its runs. */
	private async execute(
		config: IConfig,
	): Promise<Pick<IResult, 'outcome' | 'error'>> {
		const archiver = this.archiver as Archiver;
		const uploader = this.uploader as Uploader;
		const poller = this.poller as Poller;
		const spinner = ora('Starting Cypress Project on TestingBot').start();

		try {
			const zipFile = await archiver.start();
			if (this.argv.githubCheck) {
				this.githubCheck = new GithubCheck(config, this.ci);
				await this.githubCheck.start();
			}
			const response = await uploader.start(zipFile);
			this.projectId = response.id;
			this.project = response;
			spinner.succeed('Cypress Project is now running on TestingBot');

			const { runs } = await poller.check(response.id, spinner, {
				failFast: this.argv.failFast,
				deadline: this.argv.timeout
					? Date.now() + this.argv.timeout * 60 * 1000
					: undefined,
			});

			if (process.env.TESTINGBOT_CI) {
				for (const testCase of this.parseTestCases(runs)) {
					log.info(`TestingBotSessionId=${testCase.sessionId}`);
				}
			}
			return { outcome: this.parseSuccess(runs) ? 'passed' : 'failed' };
		} catch (err: any) {
			if (!this.projectId) {
				spinner.fail('Cypress Project did not start on TestingBot');
			}
			// Release whatever is still queued or running remotely for this project.
			await this.stopJob().catch(() => false);
			return {
				outcome: err instanceof FailFastError ? 'failed' : 'error',
				error: (err && err.message) || String(err),
			};
		}
	}

	private async saveReport(config: IConfig): Promise<void> {
		if (!this.argv.r || !this.projectId) {
			return;
		}
		try {
			const reporter = new Reporter(config, this.projectId, this.argv.o);
			await reporter.format(
				this.argv.r as IFormatType,
				this.poller?.lastRuns || [],
			);
		} catch (err: any) {
			// The tests decide the exit code, not the report.
			log.error(
				chalk.white.bgRed.bold(
					`Could not save the ${this.argv.r} report: ${err.message}`,
				),
			);
		}
	}
}

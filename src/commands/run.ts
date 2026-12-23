import log from '../log';
import Archiver from '../utils/archiver';
import Uploader from '../utils/uploader';
import Poller, { IRun, ITest } from '../utils/poller';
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
	private argv: Arguments;

	constructor(argv: Arguments) {
		if (typeof argv.cf === 'string') {
			this.configFilePath = argv.cf;
		}
		this.argv = argv;
	}

	private shuttingDown = false;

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
			const realTime = io('https://hub.testingbot.com:3031');
			realTime.emit('join', `cypress_${this.projectId}`);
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

	public async start(): Promise<void> {
		let config: IConfig;
		try {
			config = await Config.getConfig(this.configFilePath || `testingbot.json`);
		} catch (err: any) {
			log.error(
				chalk.white.bgRed.bold(
					`Configuration file problem: ${err.message} for Config File: ${
						this.configFilePath || `testingbot.json`
					}`,
				),
			);
			process.exit(1);
		}

		const configValidationErrors = Config.validate(config);

		if (configValidationErrors.length > 0) {
			log.error(
				chalk.white.bgRed.bold(
					`Configuration errors:\n${configValidationErrors.join('\n')}`,
				),
			);
			process.exit(1);
		}

		this.config = config;

		this.applyArgsToConfig();

		this.archiver = new Archiver(
			this.config,
			this.configFilePath || 'testingbot.json',
		);
		this.uploader = new Uploader(this.config);
		this.poller = new Poller(this.config, this);
		this.tunnel = new Tunnel(this.config);

		let zipFile: string;

		if (!this.archiver || !this.uploader) {
			log.error(chalk.white.bgRed.bold(`Invalid state, please try again`));
			process.exit(1);
		}

		// Before the tunnel starts, so Ctrl-C at any point closes it.
		this.registerCloseHandlers();

		if (this.config.run_settings.start_tunnel) {
			const tunnelSpinner = ora('Starting TestingBot Tunnel').start();
			try {
				await this.tunnel.start();
				tunnelSpinner.clear();
			} catch (err: any) {
				log.error(chalk.white.bgRed.bold(err.message));
				await this.tunnel.stop();
				process.exit(1);
			}
			tunnelSpinner.succeed('TestingBot Tunnel Ready');
		}

		const uploadSpinner = ora('Starting Cypress Project on TestingBot').start();
		try {
			zipFile = await this.archiver.start();
		} catch (err) {
			log.error(chalk.white.bgRed.bold(err));
			if (config.run_settings.start_tunnel) {
				await this.tunnel.stop();
			}
			process.exit(1);
		}

		let success = false;
		let runs: IRun[] = [];

		try {
			const response = await this.uploader.start(zipFile);
			this.projectId = response.id;
			uploadSpinner.succeed('Cypress Project is now running on TestingBot');

			const poller = await this.poller.check(response.id, uploadSpinner);
			runs = poller.runs;
			const testCases = this.parseTestCases(poller.runs);
			success = this.parseSuccess(poller.runs);

			if (process.env.TESTINGBOT_CI && testCases.length > 0) {
				for (let i = 0; i < testCases.length; i++) {
					const testCase = testCases[i];
					console.log(`TestingBotSessionId=${testCase.sessionId}`);
				}
			}
		} catch (err: any) {
			if (err) {
				log.error(
					chalk.white.bgRed.bold(err && err.message ? err.message : err),
				);
			}
			// Release whatever is still queued or running remotely for this project.
			await this.stopJob().catch(() => false);
		} finally {
			if (config.run_settings.start_tunnel) {
				await this.tunnel.stop();
			}
			if (this.argv.r && this.projectId) {
				try {
					const reporter = new Reporter(
						this.config,
						this.projectId,
						this.argv.o,
					);
					await reporter.format(this.argv.r as IFormatType, runs);
				} catch (err: any) {
					// The tests decide the exit code, not the report.
					log.error(
						chalk.white.bgRed.bold(
							`Could not save the ${this.argv.r} report: ${err.message}`,
						),
					);
				}
			}

			process.exit(success === true ? 0 : 1);
		}
	}
}

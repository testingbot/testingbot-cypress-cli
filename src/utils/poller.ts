import { setTimeout as sleep } from 'timers/promises';
import { ApiError, apiRequest } from './api';
import { IConfig } from './config';
import log from '../log';
import ora from 'ora';
import RunProject from '../commands/run';

interface IEnvironment {
	name: string;
	os: string;
	version: string;
}

export interface ITest {
	sessionId: string;
	environment: IEnvironment;
}

enum IStatus {
	WAITING = 'WAITING',
	READY = 'READY',
	FAILED = 'FAILED',
	DONE = 'DONE',
}

export interface IRun {
	status: IStatus;
	capabilities: any;
	errors: string[];
	test?: ITest;
	success: boolean;
}

interface IPollResponse {
	runs: IRun[];
	version: string;
	build?: string;
	build_id?: number;
	success: boolean;
}

export interface IOutcome {
	failed: boolean;
	reason?: string;
}

export interface IPollLimits {
	/** How long runs may wait for a free parallel slot. */
	queueMs: number;
	/** How long a single run may take once it has started. */
	runMs: number;
}

export interface IPollOptions {
	/** Stop at the first failed run instead of waiting for the others. */
	failFast?: boolean;
	/** Give up at this time (--timeout). */
	deadline?: number;
}

/** --fail-fast stopped the project: a test failure, not a technical one. */
export class FailFastError extends Error {}

const MINUTE = 60 * 1000;

// Safety nets, a little above the server's own limits: it fails a run that
// waited 6 hours for a slot, and ends a session after 3500 seconds. Giving up
// earlier would stop runs that are still going to finish.
const DEFAULT_LIMITS: IPollLimits = {
	queueMs: 6 * 60 * MINUTE + 15 * MINUTE,
	runMs: 65 * MINUTE,
};

export default class Poller {
	private config: IConfig;
	private runner: Pick<RunProject, 'onReady'>;
	private pollIntervalMs: number;
	private limits: IPollLimits;
	private runningSince = new Map<string, number>();
	private linkShown = false;
	private lastProgress = '';
	/** The runs as last seen, also when check() rejects. */
	public lastRuns: IRun[] = [];
	public buildId: number | undefined;
	private static readonly MAX_CONSECUTIVE_API_ERRORS = 30;
	// Runs are created asynchronously after the upload; if none appear within
	// this many polls, TestingBot did not start anything for the project.
	private static readonly MAX_POLLS_WITHOUT_RUNS = 30;

	constructor(
		config: IConfig,
		runner: Pick<RunProject, 'onReady'>,
		pollIntervalMs = 2000,
		limits: IPollLimits = DEFAULT_LIMITS,
	) {
		this.config = config;
		this.runner = runner;
		this.pollIntervalMs = pollIntervalMs;
		this.limits = limits;
	}

	/**
	 * Decides whether the remote side has failed for good. A run whose status is
	 * FAILED (or anything this CLI does not know) will never reach DONE, and a
	 * run whose session id starts with "error" is one the grid could not start
	 * (for example "Cypress did not respond after 20 seconds"): the API keeps
	 * reporting it as READY, so without this check the CLI polled until it was
	 * killed.
	 */
	public static failure(response: IPollResponse): IOutcome {
		const reasons: string[] = [];
		for (const run of response.runs || []) {
			const env = Poller.describe(run);
			const known = Object.values(IStatus) as string[];
			if (run.status === IStatus.FAILED || !known.includes(run.status)) {
				const errors = (run.errors || []).filter(Boolean).join('; ');
				reasons.push(
					`${env}: run ${run.status}${errors ? ` (${errors})` : ''}`,
				);
			} else if (
				run.test &&
				typeof run.test.sessionId === 'string' &&
				run.test.sessionId.startsWith('error')
			) {
				reasons.push(`${env}: the remote Cypress session failed to start`);
			}
		}
		if (reasons.length === 0) {
			return { failed: false };
		}
		return { failed: true, reason: reasons.join('\n') };
	}

	private static describe(run: IRun): string {
		const caps = run.capabilities || {};
		const parts = [caps.browserName, caps.version, caps.platform].filter(
			Boolean,
		);
		return parts.length > 0 ? parts.join(' ') : 'run';
	}

	public async check(
		id: number,
		spinner: ora.Ora,
		options: IPollOptions = {},
	): Promise<IPollResponse> {
		this.runner.onReady();
		const startedAt = Date.now();
		let apiErrors = 0;
		let pollsWithoutRuns = 0;

		for (;;) {
			await sleep(this.pollIntervalMs);

			// Before the request, so an API that is down does not postpone it.
			if (options.deadline !== undefined && Date.now() >= options.deadline) {
				spinner.fail('Cypress Project did not finish in time');
				throw new Error('The project did not finish within --timeout.');
			}

			let response: IPollResponse;
			try {
				response = await this.getApiResponse(id);
				apiErrors = 0;
			} catch (err: any) {
				apiErrors += 1;
				if (
					!Poller.isTemporary(err) ||
					apiErrors >= Poller.MAX_CONSECUTIVE_API_ERRORS
				) {
					spinner.fail('Could not retrieve the Cypress Project status');
					throw new Error(`TestingBot API error: ${err.message}`, {
						cause: err,
					});
				}
				continue;
			}

			if (!response.runs || response.runs.length === 0) {
				// An empty list used to count as DONE, and every() over it as
				// success: a project that never ran reported a green build.
				pollsWithoutRuns += 1;
				if (pollsWithoutRuns > Poller.MAX_POLLS_WITHOUT_RUNS) {
					spinner.fail('Cypress Project did not start on TestingBot');
					throw new Error(
						'TestingBot did not create any runs for this project. Check the browsers and run_settings in testingbot.json.',
					);
				}
				continue;
			}

			this.lastRuns = response.runs;
			this.buildId = response.build_id;

			const outcome = Poller.failure(response);
			if (outcome.failed) {
				spinner.fail('Cypress Project failed on TestingBot');
				throw new Error(outcome.reason);
			}

			this.showProgress(response);

			if (response.runs.every((run) => run.status === IStatus.DONE)) {
				response.success = this.isSuccess(response);
				const message = 'Cypress Project has finished running on TestingBot';
				if (response.success) {
					spinner.succeed(message);
				} else {
					spinner.fail(message);
				}
				return response;
			}

			const failed = response.runs.find(
				(run) => run.status === IStatus.DONE && !run.success,
			);
			if (options.failFast && failed) {
				spinner.fail('Cypress Project failed on TestingBot');
				throw new FailFastError(
					`${Poller.describe(failed)} failed, stopping the other runs (--fail-fast).`,
				);
			}

			this.checkLimits(response, startedAt);
		}
	}

	/** Client errors (bad credentials, unknown project) do not go away. */
	private static isTemporary(err: any): boolean {
		const status = err instanceof ApiError ? err.status : undefined;
		return (
			status === undefined ||
			status < 400 ||
			status >= 500 ||
			status === 408 ||
			status === 429
		);
	}

	/** The build link once, and a line whenever runs start or finish. */
	private showProgress(response: IPollResponse): void {
		if (response.build_id && !this.linkShown) {
			this.linkShown = true;
			log.info(`Cypress Job started.
View results on https://testingbot.com/members/builds/${response.build_id}`);
		}

		if (response.runs.length < 2) {
			return;
		}
		const count = (status: IStatus): number =>
			response.runs.filter((run) => run.status === status).length;
		const progress = `Runs: ${count(IStatus.DONE)} finished, ${count(
			IStatus.READY,
		)} running, ${count(IStatus.WAITING)} queued`;
		if (progress !== this.lastProgress) {
			this.lastProgress = progress;
			log.info(progress);
		}
	}

	private checkLimits(response: IPollResponse, startedAt: number): void {
		const now = Date.now();
		response.runs.forEach((run, index) => {
			if (run.status === IStatus.WAITING) {
				if (now - startedAt > this.limits.queueMs) {
					throw new Error(
						`${Poller.describe(run)}: no parallel slot became free, giving up.`,
					);
				}
				return;
			}
			if (run.status !== IStatus.READY) {
				return;
			}
			// Per run: with more runs than parallel slots they start one after the
			// other, so the project as a whole can take much longer.
			const key = run.test?.sessionId || `run-${index}`;
			const since = this.runningSince.get(key) ?? now;
			this.runningSince.set(key, since);
			if (now - since > this.limits.runMs) {
				throw new Error(
					`${Poller.describe(run)}: still running after ${Math.round(
						this.limits.runMs / MINUTE,
					)} minutes, giving up.`,
				);
			}
		});
	}

	private isSuccess(response: IPollResponse): boolean {
		return (
			response.runs.length > 0 &&
			response.runs.every((testRun) => testRun.success)
		);
	}

	protected async getApiResponse(id: number): Promise<IPollResponse> {
		return apiRequest<IPollResponse>(this.config, {
			method: 'GET',
			path: `/cypress/${id}`,
		});
	}
}

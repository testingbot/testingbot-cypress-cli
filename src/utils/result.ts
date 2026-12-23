import fs from 'fs';
import path from 'path';
import { CiRepoMetadata } from './ci-env';
import { IRun } from './poller';

/**
 * How a run ended.
 * - passed / failed: the tests gave a verdict.
 * - error: the CLI, the API or the grid failed before there was one, or the
 *   run took longer than --timeout.
 */
export type Outcome = 'passed' | 'failed' | 'error';

export interface IRunResult {
	status: string;
	success: boolean;
	browserName?: string;
	version?: string;
	platform?: string;
	specs?: string[];
	sessionId?: string;
	url?: string;
}

/** The document that --json and --json-file write. */
export interface IResult {
	outcome: Outcome;
	success: boolean;
	projectId?: number;
	url?: string;
	error?: string;
	ci?: CiRepoMetadata;
	runs: IRunResult[];
}

export const toRunResult = (run: IRun): IRunResult => {
	const caps = run.capabilities || {};
	return {
		status: run.status,
		success: run.success === true,
		browserName: caps.browserName,
		version: caps.version === undefined ? undefined : String(caps.version),
		platform: caps.platform,
		specs: Array.isArray(caps.cypressSpecs) ? caps.cypressSpecs : undefined,
		sessionId: run.test?.sessionId,
		url: run.test
			? `https://testingbot.com/members/tests/${run.test.sessionId}`
			: undefined,
	};
};

export const writeJson = async (
	result: IResult,
	options: { stdout?: boolean; file?: string },
): Promise<void> => {
	const document = `${JSON.stringify(result, null, 2)}\n`;
	if (options.stdout) {
		// Wait for it: process.exit() would cut off a pending write to a pipe.
		await new Promise<void>((resolve) =>
			process.stdout.write(document, () => resolve()),
		);
	}
	if (options.file) {
		const file = path.resolve(options.file);
		await fs.promises.mkdir(path.dirname(file), { recursive: true });
		await fs.promises.writeFile(file, document);
	}
};

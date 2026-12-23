import fs from 'fs';
import os from 'os';
import path from 'path';
import log from '../log';
import { IResult, IRunResult } from './result';

/**
 * Shows the results in the CI system itself:
 * - GitHub Actions: a table on the job summary page, and an error annotation
 *   for each failed run.
 * - Azure Pipelines: the same table on the build's Extensions tab, and an
 *   error in the build's issues for each failed run.
 *
 * Annotations are commands on stdout, so they are left out with --json.
 * TESTINGBOT_CI_SUMMARY=0 turns all of it off. A problem in here never fails
 * the run.
 */

const MAX_ANNOTATIONS = 10; // what GitHub shows per step

const browser = (run: IRunResult): string =>
	[run.browserName, run.version, run.platform].filter(Boolean).join(' ') ||
	'run';

const cell = (text: string, max = 200): string => {
	const flat = text
		.replace(/\s+/g, ' ')
		.replace(/[\\|]/g, '\\$&')
		.replace(/</g, '&lt;')
		.trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const state = (run: IRunResult): string => {
	if (run.success) {
		return 'passed';
	}
	return run.status === 'DONE' || run.status === 'FAILED'
		? 'failed'
		: 'not finished';
};

export const renderMarkdown = (result: IResult): string => {
	const failed = result.runs.filter((run) => !run.success).length;
	const verdict = result.success
		? '✅ passed'
		: result.runs.length > 0
			? `❌ ${failed} of ${result.runs.length} run(s) did not pass`
			: '❌ did not run';
	const lines = [`### TestingBot Cypress: ${verdict}`, ''];
	if (result.error) {
		lines.push(`> ${cell(result.error, 500)}`, '');
	}
	if (result.url) {
		lines.push(`[Open in TestingBot](${result.url})`, '');
	}
	if (result.runs.length > 0) {
		lines.push('| | Browser | Specs | Result |', '|---|---|---|---|');
		for (const run of result.runs) {
			const text = state(run);
			lines.push(
				`| ${run.success ? '✅' : '❌'} | ${cell(browser(run))} | ${cell(
					(run.specs || []).join(', '),
				)} | ${run.url ? `[${text}](${run.url})` : text} |`,
			);
		}
	}
	return `${lines.join('\n')}\n`;
};

/** A title and message per problem. */
const problems = (result: IResult): { title: string; message: string }[] => {
	const failed = result.runs
		.filter((run) => state(run) === 'failed')
		.map((run) => ({
			title: `TestingBot: ${browser(run)}`,
			message: ['Cypress run failed', (run.specs || []).join(', '), run.url]
				.filter(Boolean)
				.join('\n'),
		}));
	if (result.outcome === 'error' && result.error) {
		failed.unshift({ title: 'TestingBot', message: result.error });
	}
	return failed.slice(0, MAX_ANNOTATIONS);
};

const githubEscape = (text: string): string =>
	text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export const githubAnnotations = (result: IResult): string[] =>
	problems(result).map(
		({ title, message }) =>
			`::error title=${githubEscape(title)
				.replace(/:/g, '%3A')
				.replace(/,/g, '%2C')}::${githubEscape(message)}`,
	);

export const azureAnnotations = (result: IResult): string[] =>
	problems(result).map(
		({ title, message }) =>
			`##vso[task.logissue type=error]${`${title}: ${message}`.replace(/\s*[\r\n]+\s*/g, ' ')}`,
	);

export const publishCiSummary = async (
	result: IResult,
	stdoutReserved: boolean,
	env: NodeJS.ProcessEnv = process.env,
): Promise<void> => {
	if (env.TESTINGBOT_CI_SUMMARY === '0') {
		return;
	}
	try {
		if (env.GITHUB_ACTIONS === 'true') {
			if (env.GITHUB_STEP_SUMMARY) {
				await fs.promises.appendFile(
					env.GITHUB_STEP_SUMMARY,
					renderMarkdown(result),
				);
			}
			if (!stdoutReserved) {
				githubAnnotations(result).forEach((line) => console.log(line));
			}
		} else if (env.TF_BUILD?.toLowerCase() === 'true' && !stdoutReserved) {
			const file = path.join(
				env.AGENT_TEMPDIRECTORY || os.tmpdir(),
				`testingbot-cypress-${result.projectId ?? process.pid}.md`,
			);
			await fs.promises.writeFile(file, renderMarkdown(result));
			console.log(`##vso[task.uploadsummary]${file}`);
			azureAnnotations(result).forEach((line) => console.log(line));
		}
	} catch (err: any) {
		log.warn(`Could not write the CI summary: ${err.message}`);
	}
};

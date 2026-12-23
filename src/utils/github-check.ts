import log from '../log';
import { apiRequest } from './api';
import { CiRepoMetadata } from './ci-env';
import { IConfig } from './config';

/**
 * --github-check: a TestingBot status check on the commit, through the
 * TestingBot GitHub App. It never fails the run.
 */
export default class GithubCheck {
	private started = false;

	constructor(
		private readonly config: IConfig,
		private readonly ci: CiRepoMetadata,
	) {}

	private get path(): string {
		return `/builds/${encodeURIComponent(
			this.config.run_settings.build_name,
		)}/ci`;
	}

	/** The check belongs to a build, so the runs need a build name. */
	public async start(): Promise<void> {
		const { repoOwner, repoName, commitSha, branch, pullRequestId } = this.ci;
		if (!repoOwner || !repoName || !commitSha) {
			log.warn(
				'--github-check: no GitHub repository and commit found in the CI environment, skipping the check.',
			);
			return;
		}
		const { build_name } = this.config.run_settings;
		if (!build_name || build_name === 'build-name') {
			this.config.run_settings.build_name = [branch, commitSha.slice(0, 7)]
				.filter(Boolean)
				.join(' ');
		}
		try {
			await apiRequest(this.config, {
				method: 'POST',
				path: this.path,
				data: {
					repo: `${repoOwner}/${repoName}`,
					commit_sha: commitSha,
					branch,
					pull_request_number: pullRequestId
						? Number(pullRequestId)
						: undefined,
				},
			});
			this.started = true;
		} catch (err: any) {
			log.warn(`Could not create the GitHub check: ${err.message}`);
		}
	}

	public async finish(): Promise<void> {
		if (!this.started) {
			return;
		}
		this.started = false;
		try {
			await apiRequest(this.config, {
				method: 'PUT',
				path: this.path,
				data: {},
				timeoutMs: 10_000,
			});
		} catch (err: any) {
			log.warn(`Could not update the GitHub check: ${err.message}`);
		}
	}
}

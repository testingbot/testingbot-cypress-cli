import { apiRequest } from './api';
import { IConfig } from './config';
import JUnitFormatter, { IReportData } from './formatters/junit';
import { IRun } from './poller';
import log from '../log';
import fs from 'fs';
const fsPromises = fs.promises;

export enum IFormatType {
	JSON = 'json',
	JUNIT = 'junit',
}

interface IReport {
	success: boolean;
	report: any;
}

export interface IReportOptions {
	mochaFile?: string;
	toConsole?: boolean;
}

export default class Reporter {
	private config: IConfig;
	private projectId: number;
	private reportOptions: IReportOptions;

	constructor(
		config: IConfig,
		projectId: number,
		reportOptions: string | undefined,
	) {
		this.config = config;
		this.projectId = projectId;
		this.reportOptions = this.parseOptions(reportOptions);
	}

	private parseOptions(reportOptions: string | undefined): IReportOptions {
		if (!reportOptions) {
			return {} as IReportOptions;
		}

		const parsedOptions: IReportOptions = {};

		const splitArguments = reportOptions.split(',');
		for (let i = 0; i < splitArguments.length; i++) {
			const argumentData = splitArguments[i].split('=');
			if (argumentData.length < 2) {
				continue;
			}
			const key = argumentData[0];
			const value = argumentData[1];

			switch (key) {
				case 'mochaFile':
					parsedOptions['mochaFile'] = value;
					break;
				case 'toConsole':
					parsedOptions['toConsole'] = value === 'true';
					break;
			}
		}

		return parsedOptions;
	}

	/**
	 * `report` is a JSON object, or the same as a string from older versions of
	 * the API.
	 */
	private static parseReport(report: any): any {
		const parsed = typeof report === 'string' ? JSON.parse(report) : report;
		return parsed && typeof parsed === 'object' ? parsed : {};
	}

	/** One test per run, for projects that have no test-level report. */
	private static resultsFromRuns(runs: IRun[]): IReportData {
		return {
			results: [
				{
					title: 'Cypress runs',
					tests: runs.map((run) => {
						const caps = run.capabilities || {};
						const browser = [caps.browserName, caps.version, caps.platform]
							.filter(Boolean)
							.join(' ');
						const specs = Array.isArray(caps.cypressSpecs)
							? caps.cypressSpecs.join(', ')
							: '';
						return {
							fullTitle: [browser || 'run', specs].filter(Boolean).join(': '),
							pass: run.success,
							fail: !run.success,
							err: run.success
								? {}
								: {
										message: `Cypress run failed${
											run.test
												? `: https://testingbot.com/members/tests/${run.test.sessionId}`
												: ''
										}`,
									},
						};
					}),
				},
			],
		};
	}

	public async format(
		formatType: IFormatType,
		runs: IRun[] = [],
	): Promise<void> {
		const report = Reporter.parseReport((await this.getReport()).report);
		const hasResults =
			Array.isArray(report.results) && report.results.length > 0;

		if (formatType === IFormatType.JUNIT) {
			// Without test results, a report on the runs beats an empty one, which
			// CI systems show as nothing having failed.
			if (!hasResults) {
				log.warn(
					'TestingBot has no test-level results for this project, the report lists the runs instead.',
				);
			}
			await new JUnitFormatter(
				hasResults ? report : Reporter.resultsFromRuns(runs),
				this.reportOptions,
			).format();
			return;
		}

		// default: save as json
		let outputFileName = 'results.json';
		if (this.reportOptions && this.reportOptions.mochaFile) {
			outputFileName = this.reportOptions.mochaFile;
		}

		await fsPromises.writeFile(outputFileName, JSON.stringify(report));
	}

	public async getReport(): Promise<IReport> {
		return apiRequest<IReport>(this.config, {
			method: 'GET',
			path: `/cypress/${this.projectId}/report`,
		});
	}
}

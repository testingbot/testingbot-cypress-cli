import { apiRequest } from './api';
import { IConfig } from './config';
import JUnitFormatter from './formatters/junit';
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

	public async format(formatType: IFormatType): Promise<any> {
		const reportData = await this.getReport();

		if (formatType === IFormatType.JUNIT) {
			const junitFormatter = new JUnitFormatter(reportData, this.reportOptions);
			return junitFormatter.format();
		}

		// default: save as json
		let outputFileName = 'results.json';
		if (this.reportOptions && this.reportOptions.mochaFile) {
			outputFileName = this.reportOptions.mochaFile;
		}

		await fsPromises.writeFile(outputFileName, reportData.report);
	}

	public async getReport(): Promise<IReport> {
		return apiRequest<IReport>(this.config, {
			method: 'GET',
			path: `/cypress/${this.projectId}/report`,
		});
	}
}

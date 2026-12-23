import { IReportOptions } from '../reporter';
import fs from 'fs';
import { create } from 'xmlbuilder2';
const fsPromises = fs.promises;

/** One test in the mochawesome report that TestingBot returns. */
interface IReportTest {
	title?: string;
	fullTitle?: string;
	duration?: number;
	pass?: boolean;
	fail?: boolean;
	pending?: boolean;
	skipped?: boolean;
	err?: { message?: string; estack?: string };
}

interface IReportSuite {
	title?: string;
	file?: string;
	tests?: IReportTest[];
	suites?: IReportSuite[];
}

export interface IReportData {
	results: IReportSuite[];
}

const isFailed = (test: IReportTest): boolean =>
	test.fail === true || !!(test.err && test.err.message);
const isSkipped = (test: IReportTest): boolean =>
	!isFailed(test) && (test.pending === true || test.skipped === true);
const seconds = (tests: IReportTest[]): number =>
	tests.reduce((total, test) => total + (test.duration || 0), 0) / 1000;

export default class JUnitFormatter {
	private reportData: IReportData;
	private reportOptions: IReportOptions;

	constructor(reportData: IReportData, reportOptions: IReportOptions) {
		this.reportData = reportData;
		this.reportOptions = reportOptions;
	}

	/** Every suite that has tests of its own; describe() blocks can be nested. */
	private flatten(suite: IReportSuite, parent = ''): IReportSuite[] {
		const title = [parent, suite.title].filter(Boolean).join(' ');
		const nested = (suite.suites || []).flatMap((child) =>
			this.flatten(child, title),
		);
		return suite.tests && suite.tests.length > 0
			? [{ ...suite, title: title || suite.file || 'Cypress' }, ...nested]
			: nested;
	}

	public async format(): Promise<IReportData> {
		const suites = this.reportData.results.flatMap((result) =>
			this.flatten(result),
		);
		const allTests = suites.flatMap((suite) => suite.tests || []);

		const doc = create({ invalidCharReplacement: '' }).ele('testsuites', {
			name: 'Cypress Tests',
			tests: allTests.length,
			failures: allTests.filter(isFailed).length,
			skipped: allTests.filter(isSkipped).length,
			time: seconds(allTests),
		});

		for (const suite of suites) {
			const tests = suite.tests || [];
			const suiteElement = doc.ele('testsuite', {
				name: suite.title,
				timestamp: new Date().toISOString(),
				tests: tests.length,
				failures: tests.filter(isFailed).length,
				skipped: tests.filter(isSkipped).length,
				time: seconds(tests),
			});

			for (const test of tests) {
				const name = test.fullTitle || test.title || 'test';
				const testElement = suiteElement.ele('testcase', {
					name,
					classname: name,
					time: seconds([test]),
				});
				if (isFailed(test)) {
					testElement
						.ele('failure', { message: test.err?.message || 'Test failed' })
						.txt(test.err?.estack || '');
				} else if (isSkipped(test)) {
					testElement.ele('skipped');
				}
			}
		}

		const xml = doc.end({ prettyPrint: true });

		let outputFileName = 'test-results.xml';
		if (this.reportOptions && this.reportOptions.mochaFile) {
			outputFileName = this.reportOptions.mochaFile;
		}

		await fsPromises.writeFile(outputFileName, xml);

		return this.reportData;
	}
}

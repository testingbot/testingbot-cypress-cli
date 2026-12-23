import fs from 'fs';
const fsPromises = fs.promises;

interface IAuth {
	key: string;
	secret: string;
}

export interface ICapability {
	browserName: string;
	platform: string;
	version: string | number;
	screenResolution?: string;
	localHttpPorts?: number[];
	build?: string;
	headless?: boolean;
	cypressEnv?: string[];
	cypressSpecs?: string[];
	cypressVersion?: string;
}

interface IRunSettings {
	cypress_project_dir: string;
	build_name: string;
	npm_dependencies: any;
	package_config_options: any;
	start_tunnel: boolean;
	local_ports: number[];
	exclude: string[];
	realTimeLogs: boolean;
	parallel: number;
	headless?: boolean;
	cypressEnv: string[];
	cypressSpecs: string;
	cypressVersion: string;
}

export interface IConfig {
	auth: IAuth;
	browsers: ICapability[];
	run_settings: IRunSettings;
	tunnel_settings: any;
}

const isUnset = (value: string): boolean =>
	value === '' || /^<Your TestingBot (key|secret)>$/.test(value);

export default {
	async getConfig(configFilePath: string): Promise<IConfig> {
		const configString = await fsPromises.readFile(configFilePath);
		const configObject: IConfig = JSON.parse(configString.toString());

		if (
			!configObject ||
			typeof configObject !== 'object' ||
			Array.isArray(configObject)
		) {
			throw new Error('it should contain a JSON object');
		}

		// A missing section is reported by validate(), or filled in from the
		// environment, instead of crashing on the first property read.
		configObject.auth = {
			key: configObject.auth?.key || '',
			secret: configObject.auth?.secret || '',
		};
		if (isUnset(configObject.auth.key)) {
			configObject.auth.key = process.env.TESTINGBOT_KEY || '';
		}
		if (isUnset(configObject.auth.secret)) {
			configObject.auth.secret = process.env.TESTINGBOT_SECRET || '';
		}
		configObject.run_settings = configObject.run_settings || {};
		configObject.run_settings.local_ports =
			configObject.run_settings.local_ports || [];

		return configObject;
	},

	validate(config: IConfig): string[] {
		const errors: string[] = [];
		if (isUnset(config.auth.key)) {
			errors.push(
				`Please add a valid TestingBot key in the testingbot.json file`,
			);
		}
		if (isUnset(config.auth.secret)) {
			errors.push(
				`Please add a valid TestingBot secret in the testingbot.json file`,
			);
		}

		if (!Array.isArray(config.browsers) || config.browsers.length === 0) {
			errors.push(`Please add at least one browser to 'browsers'`);
		}

		if (config.run_settings.cypress_project_dir) {
			try {
				const projectDirExists = fs
					.statSync(config.run_settings.cypress_project_dir)
					.isDirectory();
				if (!projectDirExists) {
					throw new Error();
				}
			} catch {
				errors.push(
					`The supplied cypress_project_dir in testingbot.json is not a directory: ${config.run_settings.cypress_project_dir}`,
				);
			}
		}

		return errors;
	},
};

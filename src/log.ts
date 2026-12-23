import tracer from 'tracer';

let stream: NodeJS.WriteStream = process.stdout;

const logger = tracer.console({
	level: 'info',
	format: '{{message}}',
	transport: (data) => {
		stream.write(`${data.output}\n`);
	},
});

/** With --json, stdout is only for the JSON document. */
export const logToStderr = (): void => {
	stream = process.stderr;
};

export default logger;

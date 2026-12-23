# TestingBot Cypress CLI
[![npm version](https://badge.fury.io/js/testingbot-cypress-cli.svg)](https://badge.fury.io/js/testingbot-cypress-cli)

The `testingbot-cypress-cli` is command-line interface (CLI) which
allows you to run Cypress tests on TestingBot. TestingBot provides a 
large grid of browsers and devices to run both manual and automated tests.

-   [Quick Start](#quick-start)
-   [Documentation](#documentation)
-   [Getting Help](#getting-help)
-   [License](#license)

## Quick Start
To get started, simply install the CLI and configure it to use your Cypress project:

### Install the CLI

The CLI needs Node.js 20.19 or higher (or 22.12 and higher). You can install it via `npm` or `yarn`:

```bash
$ npm install -g testingbot-cypress-cli
```

To use the CLI in combination with [TestingBot Tunnel](https://testingbot.com/support/other/tunnel), you will need to have JDK8 (or higher) installed.
TestingBot Tunnel is used to connect TestingBot's browser grid with your local computer or network.

### Configure

Once the CLI is installed, you'll need to point it to a configuration file.
The configuration file will point the CLI to the Cypress project and will supply
the TestingBot credentials.

To set up a new configuration file (`testingbot.json`), simply run this command:

```bash
$ testingbot-cypress init
```

This will create a `testingbot.json` file. Please add the `key` and `secret` you obtained from the TestingBot member dashboard to its `auth` section (or use the environment variables described below).

Next, set `run_settings.cypress_project_dir` to the path of the folder that contains the Cypress configuration file.
`run_settings.start_tunnel` is `true` by default; set it to `false` if the site you test is publicly reachable (the tunnel needs Java).
As an example, you can use the [Cypress Kitchen Sink Example](https://github.com/cypress-io/cypress-example-kitchensink).

### Run tests

Now you're ready to start running your Cypress tests on TestingBot.
To start the tests, please run:
```bash
$ testingbot-cypress run
```

The project folder is uploaded without `node_modules`, `.git`, `testingbot.json` (or the file you pass with `--config-file`), and the `cypress/videos` and `cypress/screenshots` folders. Use `run_settings.exclude` to leave out more, for example `["**/.env"]`.

Once you've started this command, the tests will start to appear in the [TestingBot Dashboard](https://testingbot.com/members).

## Documentation

Please see the [TestingBot Cypress Documentation](https://testingbot.com/support/web-automate/cypress) for more documentation on how to use this CLI.

### Options for CI

| Option | |
|---|---|
| `--timeout <minutes>` | Stop the project and fail when it is not finished in time. Counts from the end of the upload and includes time in the queue. |
| `--fail-fast` | Stop the other runs as soon as one fails. |
| `--json` | Write the result to stdout as JSON. The log goes to stderr. |
| `--json-file <path>` | Write the same JSON to a file. |
| `--github-check` | Show the result as a check on the GitHub commit. Needs the TestingBot GitHub App on the repository. |
| `--proxy <url>` | Send all traffic, including the tunnel's, through an HTTP(S) proxy. `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` work too. |

The exit code is 0 when all tests passed and 1 otherwise. `outcome` in the JSON tells test failures (`failed`) from technical problems and timeouts (`error`).

In GitHub Actions and Azure Pipelines the results also appear on the job's summary page, with an error for each failed run. Set `TESTINGBOT_CI_SUMMARY=0` to turn this off.

### Something does not work?

`testingbot-cypress doctor` checks your config file, Cypress project, Java (for the tunnel), credentials and connection, without starting a test.

### Test reports

`--reporter junit` writes `test-results.xml`, `--reporter json` writes `results.json`. Use `--reporter-options mochaFile=<path>` for another file name.
If TestingBot has no results per test for a project, the JUnit report contains one test per run instead.

### Environment variables

If you prefer to keep your TestingBot credentials in environment variables, you can use `TESTINGBOT_KEY` and `TESTINGBOT_SECRET` environment variables.

If you are running this CLI in a CI/CD like Jenkins or TeamCity, you can set the
environment variable `TESTINGBOT_CI=1`. The CLI will output the `TestingBotSessionID`, in combination
with a TestingBot CI plugin you will be able to view the test's details from inside your CI.

## Getting Help

If you need help, please reach out to us via info@testingbot.com or the public TestingBot Slack: https://testingbot.com/support

## License

This project is released under MIT License. Please see the
[LICENSE.md](LICENSE.md) for more details.

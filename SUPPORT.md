# Get help with NonbiriAPI

Each site has its own operator. For access to an account, a donation decision,
a billing question or a site outage, contact that operator privately. A public
repository issue cannot change an account on someone else's server.

## Find the problem

| What happened? | What to check first |
| --- | --- |
| My client cannot connect | [Check the address, site key and exact model name](README.md#connect-a-client). Query the model list before spending credits. |
| The model list is empty | Check which models your account can use. For personal models, check the [service, selected key and model list](docs/service-connections.md#set-up-and-continue). |
| One request failed | In **Records → Calls**, find the request ID and time. Use the [failure details](docs/api-contract.md#request-failure-observations) to distinguish a client error from an upstream error. |
| Discord sign-in stopped working | Check the site's server and role rules. Operators can review [Discord access](docs/discord-access.md) and OAuth settings. |
| My server will not start | Inspect the local service journal for the first error. Check [startup settings](docs/first-run-setup.md), [hosts and proxies](docs/deployment.md), then [database compatibility](docs/database-upgrades.md). Keep the original master key. |

## Report a project issue

For a reproducible bug or documentation error, use the [bug report form](https://github.com/waiting-here/NonbiriAPI/issues/new?template=bug_report.yml).
Include the version, the steps with sample data, what you expected and what
happened. Use the [feature request form](https://github.com/waiting-here/NonbiriAPI/issues/new?template=feature_request.yml)
for proposals. Help with individual deployments is best-effort. The project
has no general support channel or enabled Discussions.

Report vulnerabilities [privately](SECURITY.md). Keep `admin.env`, key files,
tokens, cookies, authorization headers, private Discord or provider details,
databases, exports and browser profiles out of reports. Remove personal and
sensitive data from screenshots and logs. Upstream errors may echo inputs.

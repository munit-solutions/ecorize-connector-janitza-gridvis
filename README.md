# ecorize connector for Janitza GridVis

Brings the measurement data of [Janitza GridVis](https://www.janitza.com) into [ecorize](https://www.ecorize.de), the energy management software. It runs in your network next to GridVis and only makes outgoing connections: to GridVis, and to ecorize over HTTPS. Nothing has to reach it from outside.

It speaks ecorize's connector protocol, like any connector does: the [API reference](https://api.ecorize.com/api/v1/docs) describes it, and the [example connector](https://github.com/munit-solutions/ecorize-connector-example) explains it step by step. This connector is the one ecorize itself ships for GridVis.

## How it works

1. **Heartbeat.** Every minute, the connector tells ecorize that it runs and whether it reaches GridVis, and gets back the mappings to fetch: the GridVis values users chose to import in ecorize, and from when.
2. **Inventory.** When it starts, and when a user asks for it in ecorize, it sends ecorize what GridVis offers: its projects, their devices, and the values each device records at each timebase, including online recordings. Users pick the values to import from it.
3. **Values.** For each mapping, it reads the historical values from GridVis and sends them to ecorize window by window, catching up on the past first and then keeping up with new values.

What to import and from when is configured in ecorize, not here: the connector only needs to know where ecorize and GridVis are.

## Installing

In ecorize, open Settings → Connectors and create a connector for Janitza GridVis. ecorize shows its API key once, and the steps to install it with that key:

- **Docker** (Linux): the image `ecorizeapp.azurecr.io/ecorize-connector-janitza-gridvis:<version>`.
- **Windows service** (Windows Server 2016 or newer): a zip with everything it needs, including Node.js. See [`windows/README.md`](windows/README.md).

## Settings

| Variable                     | Default | Value                                                                    |
| ---------------------------- | ------- | ------------------------------------------------------------------------ |
| `ECORIZE_URL`                |         | `https://api.ecorize.com`                                                |
| `ECORIZE_API_KEY`            |         | The API key ecorize showed when the connector was created                |
| `GRIDVIS_URL`                |         | The address of the GridVis server, as seen from where the connector runs |
| `GRIDVIS_USERNAME`           |         | The GridVis user, if GridVis requires a login                            |
| `GRIDVIS_PASSWORD`           |         | The password of that user                                                |
| `HEARTBEAT_INTERVAL_SECONDS` | `60`    | How often the connector sends a heartbeat                                |
| `LOG_LEVEL`                  | `info`  | See [Log levels](#log-levels)                                            |
| `LOG_FORMAT`                 | pretty  | `json` for one JSON object per line, for example for a log aggregator    |

### Logs

Logs are human-readable by default. If they are collected by a log aggregator (Loki, Datadog, …), set `LOG_FORMAT=json` to get one JSON object per line.

Human-readable logs are only colored when they are written to a terminal. Set `NO_COLOR=1` to never color them, or `FORCE_COLOR=1` to always color them.

Docker's default `json-file` log driver doesn't rotate logs. For long-running installations, limit the log size with `--log-opt max-size=10m --log-opt max-file=5` on `docker run`, or the equivalent `logging` options in Docker Compose.

### Log levels

The connector runs at the customer's, and we usually only see its logs after something went wrong, without the chance to reproduce it with more details. So the default level, `info`, has to be enough to find out what happened, and a failure logs the evidence for it at its own level, like the values ecorize rejected, never only at a lower level that may not be switched on.

Every message is always logged at the same level, so the logs are predictable: neither its level nor whether it is logged depends on what was logged before, like how often something failed or whether something changed.

| Level   | For                                                                                                 | For example                                                                                                                                             |
| ------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fatal` | The connector can't go on and stops                                                                 | The heartbeat loop crashed, the settings are invalid                                                                                                    |
| `error` | Something a person has to act on, or data that doesn't arrive and won't by itself, with the details | ecorize rejects a window, with the values that overlap. GridVis doesn't know a mapping's address. A job fails.                                          |
| `warn`  | Something unexpected that the connector retries by itself                                           | A heartbeat that fails, or GridVis not answering it, which the next heartbeat tries again                                                               |
| `info`  | What the connector does, one line each time (default)                                               | Start and stop, with the version, addresses and log level. Every heartbeat, with what ecorize answered. Every window sent to ecorize. Inventory pushed. |
| `debug` | How it went, to reconstruct why something happened, without contents, so it can stay on for days    | Every request with method, URL, status and duration. Jobs started, skipped and finished.                                                                |
| `trace` | Everything sent and received: requests and responses with their complete bodies and headers         | The values GridVis returned and those sent to ecorize                                                                                                   |

`trace` never logs credentials: the values of the `Authorization`, `Cookie` and `Set-Cookie` headers are redacted. A window of 10,000 values takes about 2.5 MB of bodies, so a single run of a mapping that catches up can fill half of the rotated logs of the Windows service. It is meant to be switched on to reproduce a problem, and off again afterwards. The headers of a response are logged as GridVis or ecorize sent them, but its body as the client reads it: a body sent compressed is logged decompressed, while its `content-encoding` and `content-length` headers still describe the compressed one (see [undici#2514](https://github.com/nodejs/undici/issues/2514)).

## Development

You need the Node.js version in [`.nvmrc`](.nvmrc) and [pnpm](https://pnpm.io/installation).

```sh
pnpm install
cp .env.example .env   # and fill in the settings
pnpm dev               # runs the connector, and restarts it on changes
```

The [GridVis demo](https://www.gridvis-demo.de) is a GridVis server to try it against, which `.env.example` already points to.

```sh
pnpm test          # the tests
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build         # compiles to dist, which `pnpm start` runs
```

The clients for ecorize's and GridVis's APIs in `src/ecorize/sdk` and `src/gridvis/sdk` are generated from their OpenAPI documents. To generate them again, against ecorize's production API:

```sh
ECORIZE_OPENAPI_INPUT=https://api.ecorize.com/api/v1/openapi.json pnpm gen:sdk
```

### Docker

```sh
docker build --platform linux/amd64 --build-arg NODE_VERSION=$(cat .nvmrc) -t ecorize-connector-janitza-gridvis .
docker run --platform linux/amd64 --rm --env-file .env ecorize-connector-janitza-gridvis
```

### Windows service

Docker on Windows Server runs Windows containers, which can't run the Linux image. So for Windows, the connector is also published as a zip that installs it as a Windows service. It contains `node.exe`, the built connector, [WinSW](https://github.com/winsw/winsw) as the service wrapper, and the scripts and instructions in [`windows`](windows). To build it:

```sh
docker buildx build --build-arg NODE_VERSION=$(cat .nvmrc) -f Dockerfile.windows --output type=local,dest=windows-zip .
```

## Contributing

Issues and pull requests are welcome. This repository is published from ecorize's own repository, where the connector is developed together with ecorize: we apply a pull request there, and it appears here with the next release, with you as its co-author.

## License

[Apache License 2.0](LICENSE). See [`NOTICE`](NOTICE).

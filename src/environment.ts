export interface ConnectorEnvironment {
  ECORIZE_URL: string;
  ECORIZE_API_KEY: string;
  HEARTBEAT_INTERVAL_SECONDS?: string;

  GRIDVIS_URL: string;
  GRIDVIS_USERNAME?: string;
  GRIDVIS_PASSWORD?: string;

  // https://getpino.io/#/docs/api?id=level-string
  LOG_LEVEL?:
    | "fatal"
    | "error"
    | "warn"
    | "info"
    | "debug"
    | "trace"
    | "silent"
    | undefined;
  LOG_FORMAT?: "pretty" | "json" | undefined;
}

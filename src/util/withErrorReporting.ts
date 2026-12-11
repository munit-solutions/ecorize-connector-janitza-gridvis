export class RequestError extends Error {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly status: number | undefined;
  readonly body: unknown;

  constructor({
    method,
    url,
    status,
    body,
    cause,
  }: {
    method: string | undefined;
    url: string | undefined;
    status?: number | undefined;
    body?: unknown;
    cause?: Error | undefined;
  }) {
    super(
      `${method ?? "Request"} ${url ?? ""} ${status === undefined ? "failed" : `responded with ${status}`}`,
      { cause },
    );
    this.name = "RequestError";
    this.method = method;
    this.url = url;
    this.status = status;
    this.body = body;
  }
}

interface ClientWithErrorInterceptors {
  interceptors: {
    error: {
      use(
        fn: (
          error: unknown,
          response: Response | undefined,
          request: Request | undefined,
        ) => unknown,
      ): number;
    };
  };
}

export const withErrorReporting = <T extends ClientWithErrorInterceptors>(
  client: T,
): T => {
  client.interceptors.error.use(
    (error, response, request) =>
      new RequestError({
        method: request?.method,
        url: request?.url,
        ...(error instanceof Error
          ? { cause: error }
          : { status: response?.status, body: error }),
      }),
  );

  return client;
};

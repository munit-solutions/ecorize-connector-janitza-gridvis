import { describe, expect, it } from "vitest";
import { failureMessage } from "./failure-message.js";
import { RequestError } from "./withErrorReporting.js";

describe("failureMessage", () => {
  it("is the request and what the server answered", () => {
    expect(
      failureMessage(
        new RequestError({
          method: "GET",
          url: "http://gridvis.example.com:8080/rest/1/projects",
          status: 401,
          body: { error: "Invalid credentials" },
        }),
      ),
    ).toBe(
      'GET http://gridvis.example.com:8080/rest/1/projects responded with 401: {"error":"Invalid credentials"}',
    );
  });

  it("lists the problems ecorize found in a request, each with where it is", () => {
    expect(
      failureMessage(
        new RequestError({
          method: "PUT",
          url: "https://ecorize.example.com/api/v1/connector/inventory",
          status: 400,
          body: {
            code: "INVALID_REQUEST",
            message: "The request is invalid.",
            issues: [
              {
                path: ["channels", 3, "name"],
                message: "Must not be empty or only whitespace.",
              },
              { path: [], message: "Malformed JSON in request body" },
            ],
          },
        }),
      ),
    ).toBe(
      "PUT https://ecorize.example.com/api/v1/connector/inventory responded with 400: The request is invalid. channels.3.name: Must not be empty or only whitespace.; Malformed JSON in request body",
    );
  });

  it("tells each error an error gathers, like the addresses fetch couldn't connect to", () => {
    const closed = new Error("Socket closed");

    expect(
      failureMessage(
        new RequestError({
          method: "GET",
          url: "http://localhost:8080/rest/1/projects",
          cause: new TypeError("fetch failed", {
            cause: new AggregateError([
              new Error("connect ECONNREFUSED ::1:8080", { cause: closed }),
              new Error("connect ECONNREFUSED 127.0.0.1:8080", {
                cause: closed,
              }),
            ]),
          }),
        }),
      ),
    ).toBe(
      "GET http://localhost:8080/rest/1/projects failed: fetch failed: connect ECONNREFUSED ::1:8080: Socket closed, connect ECONNREFUSED 127.0.0.1:8080: Socket closed",
    );
  });

  it("tells an error that causes itself once", () => {
    const error = new Error("Loop");
    error.cause = error;

    expect(failureMessage(error)).toBe("Loop");
  });

  it.each([
    {
      shape: "a problem doesn't say where it is",
      body: {
        code: "INVALID_REQUEST",
        message: "The request is invalid.",
        issues: [{ message: "Bad request" }],
      },
    },
    {
      shape: "where a problem is isn't a path",
      body: {
        code: "INVALID_REQUEST",
        message: "The request is invalid.",
        issues: [{ path: [{ key: "x" }, null], message: "Bad request" }],
      },
    },
    {
      shape: "it has no message",
      body: {
        code: "INVALID_REQUEST",
        issues: [{ path: ["name"], message: "Bad request" }],
      },
    },
    {
      shape: "it says nothing",
      body: { code: "INVALID_REQUEST", message: "", issues: [] },
    },
  ])("tells an answer of ecorize as it is when $shape", ({ body }) => {
    expect(
      failureMessage(
        new RequestError({
          method: "PUT",
          url: "https://ecorize.example.com/api/v1/connector/inventory",
          status: 400,
          body,
        }),
      ),
    ).toBe(
      `PUT https://ecorize.example.com/api/v1/connector/inventory responded with 400: ${JSON.stringify(body)}`,
    );
  });

  it("tells ecorize's message alone when it found no problems in the request", () => {
    expect(
      failureMessage(
        new RequestError({
          method: "PUT",
          url: "https://ecorize.example.com/api/v1/connector/inventory",
          status: 400,
          body: {
            code: "INVALID_REQUEST",
            message: "The request is invalid.",
            issues: [],
          },
        }),
      ),
    ).toBe(
      "PUT https://ecorize.example.com/api/v1/connector/inventory responded with 400: The request is invalid.",
    );
  });

  it("is the request and why it couldn't be sent", () => {
    expect(
      failureMessage(
        new RequestError({
          method: "GET",
          url: "http://gridvis.example.com:8080/rest/1/projects",
          cause: new TypeError("fetch failed", {
            cause: new Error("connect ECONNREFUSED 10.0.0.5:8080"),
          }),
        }),
      ),
    ).toBe(
      "GET http://gridvis.example.com:8080/rest/1/projects failed: fetch failed: connect ECONNREFUSED 10.0.0.5:8080",
    );
  });

  it("is the message of any other error", () => {
    expect(failureMessage(new Error("unexpected version body"))).toBe(
      "unexpected version body",
    );
  });

  it("is shortened to what ecorize takes", () => {
    const message = failureMessage(new Error("x".repeat(3000)));

    expect(message).toHaveLength(2000);
    expect(message.endsWith("…")).toBe(true);
  });

  it("is never empty", () => {
    expect(failureMessage(new Error(" "))).toBe("Unknown error");
  });
});

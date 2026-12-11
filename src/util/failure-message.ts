import { RequestError } from "./withErrorReporting.js";
import type { InvalidRequestResponse } from "../ecorize/sdk/types.gen.js";

// The most ecorize takes of a message.
const MAX_MESSAGE_LENGTH = 2000;

// A problem ecorize found in a request, with where it is.
const isIssue = (issue: unknown) =>
  typeof issue === "object" &&
  issue !== null &&
  "path" in issue &&
  Array.isArray(issue.path) &&
  issue.path.every(
    (key) => typeof key === "string" || typeof key === "number",
  ) &&
  "message" in issue &&
  typeof issue.message === "string";

// ecorize's answer to a request it can't take, with each of its problems and where it is. An answer of another shape is
// told as it is.
const isInvalidRequest = (body: unknown): body is InvalidRequestResponse =>
  typeof body === "object" &&
  body !== null &&
  "code" in body &&
  body.code === "INVALID_REQUEST" &&
  "message" in body &&
  typeof body.message === "string" &&
  "issues" in body &&
  Array.isArray(body.issues) &&
  body.issues.every(isIssue);

// The text of what a server answered, as it sent it, and the problems ecorize found in a request as `path: problem`.
const bodyText = (body: unknown) => {
  if (body === undefined || body === null || body === "") return undefined;
  if (typeof body === "string") return body;
  if (isInvalidRequest(body)) {
    const text = [
      body.message,
      body.issues
        .map(({ path, message }) =>
          path.length === 0 ? message : `${path.join(".")}: ${message}`,
        )
        .join("; "),
    ]
      .filter((part) => part.trim() !== "")
      .join(" ");
    // An answer that says nothing this way is told as it is.
    if (text !== "") return text;
  }
  try {
    return JSON.stringify(body);
  } catch {
    return undefined;
  }
};

// The messages of an error and the errors that caused it, like "fetch failed" and "connect ECONNREFUSED 10.0.0.5:8080",
// up to an error that caused itself. Something thrown that isn't an error is told as it is.
const causeMessages = (error: unknown, causing: Error[] = []): string[] => {
  if (!(error instanceof Error))
    return [bodyText(error)].filter((text) => text !== undefined);
  if (causing.includes(error)) return [];
  const within = [...causing, error];
  return [
    error.message,
    // The errors it gathers, like fetch failing to connect to each address of a host, which it tells only there.
    ...(error instanceof AggregateError
      ? [
          (error.errors as unknown[])
            .map((each) =>
              causeMessages(each, within)
                .filter((message) => message.trim() !== "")
                .join(": "),
            )
            .filter((message) => message !== "")
            .join(", "),
        ]
      : []),
    ...causeMessages(error.cause, within),
  ];
};

/**
 * What went wrong, in words the user is shown as they are: the request and what the server answered, or why it couldn't
 * be sent, as far as ecorize takes it.
 */
export function failureMessage(error: unknown): string {
  const message = (
    error instanceof RequestError && error.status !== undefined
      ? [error.message, bodyText(error.body)]
      : causeMessages(error)
  )
    .filter((part) => part !== undefined && part.trim() !== "")
    .join(": ");

  const text = message === "" ? "Unknown error" : message;
  return text.length <= MAX_MESSAGE_LENGTH
    ? text
    : `${text.slice(0, MAX_MESSAGE_LENGTH - 1)}…`;
}

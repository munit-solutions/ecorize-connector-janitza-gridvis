export const parseSeconds = (name: string, value: string): number => {
  const seconds = parseInt(value, 10);

  if (isNaN(seconds) || seconds <= 0) {
    throw new Error(
      `Could not parse the environment variable \`${name}\` to a positive integer.`,
    );
  }

  return seconds;
};

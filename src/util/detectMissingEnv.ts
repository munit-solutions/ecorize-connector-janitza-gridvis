type ExhaustiveTuple<
  TUnion,
  TTuple extends readonly unknown[],
  TOriginal extends readonly unknown[] = TTuple,
> = TTuple extends readonly [infer F, ...infer R]
  ? Exclude<TUnion, F> extends never
    ? TOriginal
    : ExhaustiveTuple<Exclude<TUnion, F>, R, TOriginal>
  : never;

type RequiredLiteralKeys<T> = keyof {
  [
    K in keyof T as string extends K
      ? never
      : number extends K
        ? never
        : object extends Pick<T, K>
          ? never
          : K
  ]: 0;
};

// Should list all keys of NodeJS.ProcessEnv which are required.
// eslint-disable-next-line no-underscore-dangle
const _requiredEnvs = [
  "NODE_ENV",
  "ECORIZE_URL",
  "ECORIZE_API_KEY",
  "GRIDVIS_URL",
] as const satisfies readonly RequiredLiteralKeys<NodeJS.ProcessEnv>[];

export const detectMissingEnv = () =>
  // If this fails with the message `Type '<>' is not assignable to type 'never'.` means, that the array "_requiredEnvs" is missing some values.
  (
    _requiredEnvs satisfies ExhaustiveTuple<
      RequiredLiteralKeys<NodeJS.ProcessEnv>,
      typeof _requiredEnvs
    >
  ).filter((v) => !process.env[v]);

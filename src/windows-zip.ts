// The zip that installs the connector as a Windows service without Docker. The
// publish workflow uploads it under this name and the web app links to it, so
// `windows-zip.spec.ts` checks that `Dockerfile.windows` builds it under the
// same name.
export const windowsZipFileName = (version: string) =>
  `ecorize-connector-janitza-gridvis-${version}-windows-x64.zip`;

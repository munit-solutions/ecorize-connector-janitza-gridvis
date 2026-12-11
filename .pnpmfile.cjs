// @ts-check

module.exports = {
  hooks: {
    /**
     * `@hey-api/openapi-ts` imports the API of TypeScript 6, which TypeScript 7 no longer has. Give it TypeScript 6
     * on its own, so the project itself only has TypeScript 7.
     * @param {{ name: string, dependencies?: Record<string, string>, peerDependencies?: Record<string, string> }} pkg
     */
    readPackage(pkg) {
      if (pkg.name === "@hey-api/openapi-ts") {
        delete pkg.peerDependencies?.typescript;
        pkg.dependencies = {
          ...pkg.dependencies,
          typescript: "npm:@typescript/typescript6@^6.0.2",
        };
      }
      return pkg;
    },
  },
};

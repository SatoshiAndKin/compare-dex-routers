/** Update URLs and hashes together with scripts/verify-cdn.ts. */
export const docsAssets = {
  version: "5.36.0",
  css: {
    file: "swagger-ui.css",
    integrity: "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc",
  },
  js: {
    file: "swagger-ui-bundle.js",
    integrity: "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+",
  },
};

export function docsAssetUrl(file: string): string {
  return `https://unpkg.com/swagger-ui-dist@${docsAssets.version}/${file}`;
}

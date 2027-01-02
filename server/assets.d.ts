declare module "*/assets" {
  export const assets: Map<
    string,
    { type: string; body: string; immutable?: boolean; etag?: string }
  >;
}

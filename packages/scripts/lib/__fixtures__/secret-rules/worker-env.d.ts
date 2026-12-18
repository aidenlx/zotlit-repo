type InferredEnv = {
  readonly FORUM_SESSION_SECRET: string;
  readonly ASSETS: unknown;
};
declare namespace Cloudflare {
  interface Env extends InferredEnv {
    readonly GITHUB_TOKEN: string;
    readonly PUBLIC_KEY: string;
  }
}
interface Env extends Cloudflare.Env {
  readonly DB: unknown;
}
declare module "cloudflare:workers" {
  export const env: Cloudflare.Env;
}

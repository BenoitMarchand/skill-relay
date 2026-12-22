// esbuild bundles .yaml files as text.
declare module "*.yaml" {
  const text: string;
  export default text;
}

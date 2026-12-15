declare module "css-tree/dist/csstree.esm" {
  export const lexer: {
    matchProperty(property: string, value: string): { error: Error | null };
    matchType(type: string, value: string): { error: Error | null };
  };
}

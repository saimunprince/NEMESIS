// The two Node calls a test uses to read a stylesheet from disk (services/theme.test.ts). The
// interface itself never runs in Node, so Node's full types are not part of this project.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}

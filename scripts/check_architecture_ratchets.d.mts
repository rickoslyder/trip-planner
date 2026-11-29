export interface LeanToken {
  readonly text: string;
  readonly line: number;
}

export declare const BANNED_LEAN_TOKENS: ReadonlySet<string>;
export declare function inspectTsSource(
  text: string,
  relPath: string,
  isProduction: boolean
): string[];
export declare function tokenizeLeanIdentifiers(source: string): LeanToken[];
export declare function inspectLeanSource(source: string, relPath: string): string[];

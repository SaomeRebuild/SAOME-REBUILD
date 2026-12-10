/**
 * Native binding stub (Rule 024): RN uses Vision Camera / ML Kit.
 * Must throw so RN runtime surfaces a clear not-implemented error.
 */
export interface WebScannerHandle { stop: () => Promise<void> }

export async function startWebScanner(): Promise<WebScannerHandle> {
  throw new Error(
    '[useBarcodeScanner.native] Camera scanning not yet implemented on React Native. See RN migration backlog (react-native-vision-camera / ML Kit).',
  );
}

declare module 'xlsx-populate' {
  interface XlsxPopulateWorkbook {
    outputAsync(type?: 'arraybuffer' | 'uint8array' | 'blob' | 'base64' | 'binarystring'): Promise<ArrayBuffer | Uint8Array | Blob | string>;
  }
  interface XlsxPopulateStatic {
    fromDataAsync(data: ArrayBuffer | Uint8Array | Blob, options?: { password?: string }): Promise<XlsxPopulateWorkbook>;
  }
  const XlsxPopulate: XlsxPopulateStatic;
  export default XlsxPopulate;
}

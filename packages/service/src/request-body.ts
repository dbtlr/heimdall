// The request body, or undefined when it exceeds `limit` bytes. A body is read
// only as far as the limit, whatever its Content-Length claims.
export const readBytes = async (request: Request, limit: number) => {
  if (request.body === null) {
    return Buffer.alloc(0);
  }
  if (Number(request.headers.get('content-length') ?? 0) > limit) {
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) {
      return undefined;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

// The request body as text, or undefined when it exceeds `limit` bytes.
export const readCapped = async (request: Request, limit: number) =>
  (await readBytes(request, limit))?.toString('utf8');

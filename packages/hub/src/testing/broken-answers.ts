type Answer = (string | Uint8Array)[];

const ok = (header: string, body: string | Uint8Array): Answer => [
  `HTTP/1.1 200 OK\r\n${header}\r\n\r\n`,
  body,
];

// A gzip header and the first byte of what it announces.
const CUT = Buffer.from('1f8b0800000000000003ab', 'hex');

// Answers that make `fetch` throw an error which quotes the whole address.
export const BROKEN_ANSWERS: Record<string, Answer> = {
  'a bad chunk': ok('Transfer-Encoding: chunked', 'zz\r\nabc\r\n'),
  'a body that is not Brotli': ok('Content-Encoding: br\r\nContent-Length: 7', '{"a":1}'),
  'a body that is not gzip': ok('Content-Encoding: gzip\r\nContent-Length: 2', '{}'),
  'a gzip body cut short': ok(
    `Content-Encoding: gzip\r\nContent-Length: ${String(CUT.length)}`,
    CUT,
  ),
  'a malformed status line': ['HTTP/9.9 abc\r\n\r\n'],
  'too many headers': ok('X: a\r\n'.repeat(400).trimEnd(), '{}'),
};

// A server that sends the bytes of `answer` to any request, valid HTTP or not.
export const rawServer = (answer: () => Answer) => {
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      data: (socket) => {
        for (const part of answer()) {
          socket.write(part);
        }
        socket.end();
      },
    },
  });
  return {
    url: new URL(`http://127.0.0.1:${String(server.port)}`),
    [Symbol.dispose]: () => server.stop(true),
  };
};

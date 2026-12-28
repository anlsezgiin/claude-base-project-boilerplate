/** A normal answer is under 1 KB. The limit keeps a broken server from filling the memory. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** Takes the API host, with or without a path in front, `/v1.1` or `/v1.1/email` at the end. */
export function mailEndpoint(url: string): string {
  const { origin, pathname } = new URL(url);
  const base = pathname.replace(/(?:\/v1\.1(?:\/email)?)?\/*$/, '');
  return `${origin}${base}/v1.1/email`;
}

/** `fetch` prints a token that it cannot send, so such a token is refused first. */
export function mailHeaders(token: string): Record<string, string> {
  if (!/^[\x20-\x7e]+$/.test(token.trim())) {
    throw new Error('ZEPTOMAIL_TOKEN has a character that is not allowed');
  }
  return {
    Accept: 'application/json',
    Authorization: token.trim(),
    'Content-Type': 'application/json',
  };
}

/** Its errors never hold text from the answer. */
export async function readJsonObject(response: Response): Promise<object> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new Error('the answer is too large');
    chunks.push(chunk);
  }
  const body = parseJson(new TextDecoder().decode(Buffer.concat(chunks)));
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('no JSON body');
  }
  return body;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

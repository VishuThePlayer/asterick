const NOT_UTF8 =
  "The request body is not valid UTF-8, so non-ASCII text would be garbled. Windows curl turns command-line text into the ANSI code page: send the body from a file (--data-binary @body.json) or escape characters as \\uXXXX.";

/** Parse a JSON request body from raw bytes. Strict UTF-8: bad bytes are an error, never a silent U+FFFD. An empty or non-JSON body gives an empty object, as before. */
export function decodeUtf8Json(
  bytes: ArrayBuffer,
): { value: unknown } | { error: string } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: NOT_UTF8 };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { value: {} };
  }
}

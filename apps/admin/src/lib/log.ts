/**
 * Details for whoever debugs the site (status codes, server messages, what
 * failed), kept out of what people see. Shown in the browser console only.
 */
export function logDetail(...parts: unknown[]): void {
  // eslint-disable-next-line no-console
  console.warn(...parts);
}

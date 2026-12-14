export interface HttpGetResult {
  status: number;
  body: string;
}

/**
 * Выполняет GET-запрос с заданными заголовками и возвращает статус и тело как
 * текст. Используется как единый обработчик host entry: сервер передаёт URL и
 * заголовки (включая токен), а запрос исполняется на выбранной машине bb.
 */
export async function executeHttpGet(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<HttpGetResult> {
  const res = await fetchImpl(url, { headers, ...(signal ? { signal } : {}) });
  return { status: res.status, body: await res.text() };
}
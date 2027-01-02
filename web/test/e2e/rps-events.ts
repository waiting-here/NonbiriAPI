import type { Page } from './test';

export async function installRPSStream(page: Page) {
  await page.addInitScript(() => {
    const ordinaryFetch = window.fetch.bind(window);
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, location.href).pathname !== '/api/events') return ordinaryFetch(input, init);
      if (!new Headers(init?.headers).get('X-Expected-User-ID'))
        throw new Error('Missing game account');
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          init?.signal?.addEventListener(
            'abort',
            () => {
              if (stream === controller) stream = undefined;
              controller.close();
            },
            { once: true },
          );
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
    Object.defineProperty(window, '__rpsEmit', {
      value: (type: string, data: string, id: string) => {
        if (!stream) throw new Error('No open game stream');
        stream.enqueue(new TextEncoder().encode(`id: ${id}\nevent: ${type}\ndata: ${data}\n\n`));
      },
    });
  });
}

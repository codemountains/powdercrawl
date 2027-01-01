// The host can reuse this resource. Only a tool result chooses a map.
export function connectApp(show) {
  const protocolVersion = '2026-01-26';
  let target = '*';
  let capabilities;
  let id = 1;
  const send = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, target);
  const resize = new ResizeObserver(() =>
    send({
      method: 'ui/notifications/size-changed',
      params: { width: document.body.offsetWidth, height: document.body.offsetHeight },
    }),
  );
  const output = document.querySelector('footer output');
  function open(event) {
    const link = event.target.closest('a');
    if (!link) return;
    output.textContent = link.href;
    if (capabilities.openLinks) {
      event.preventDefault();
      send({ id: ++id, method: 'ui/open-link', params: { url: link.href } });
    }
  }
  function receive({ source, origin, data }) {
    if (source !== parent || (target !== '*' && target !== origin) || data?.jsonrpc !== '2.0') return;
    if (!capabilities) {
      if (
        data.id !== 1 ||
        data.method ||
        data.result?.protocolVersion !== protocolVersion ||
        !data.result.hostCapabilities
      )
        return;
      capabilities = data.result.hostCapabilities;
      if (origin && origin !== 'null') target = origin;
      send({ method: 'ui/notifications/initialized' });
      document.addEventListener('click', open);
      resize.observe(document.body);
    } else if (data.method === 'ui/notifications/tool-result') {
      output.textContent = '';
      void show(data.params?.isError ? {} : (data.params?.structuredContent ?? {}));
    } else if (data.method === 'ui/notifications/tool-cancelled' || data.method === 'ui/resource-teardown') {
      void show();
      if (data.method === 'ui/resource-teardown') {
        removeEventListener('message', receive);
        document.removeEventListener('click', open);
        resize.disconnect();
        send({ id: data.id, result: {} });
      }
    } else if (data.method === 'ping') send({ id: data.id, result: {} });
    else if (!data.method && data.id === id && data.result && !data.result.isError) output.textContent = '';
  }
  addEventListener('message', receive);
  send({
    id,
    method: 'ui/initialize',
    params: { protocolVersion, appInfo: { name: 'Powdercrawl', version: '1.0.0' }, appCapabilities: {} },
  });
}

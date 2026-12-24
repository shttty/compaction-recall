// Loopback OpenAI-completions endpoint for offline SDK sessions: keeps each request's messages and follows a script.
import http from 'node:http';

export async function startStub() {
  const requests = [], steps = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', async () => {
      requests.push(JSON.parse(body).messages);
      const step = steps.shift() ?? {};
      step.reached?.();
      await step.gate;
      if (step.error) {
        response.writeHead(500, { 'content-type': 'application/json' });
        return response.end(JSON.stringify({ error: { message: 'overloaded_error' } }));
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      if (step.tool) {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: 'no_such_tool', arguments: '{}' } }] });
        chunk({}, 'tool_calls');
      } else {
        chunk({ role: 'assistant', content: `reply ${requests.length}` });
        chunk({}, 'stop');
      }
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    /** Script the next request and keep it open until release(). */
    hold(step = {}) {
      let reached, release;
      const arrived = new Promise(resolve => { reached = resolve; }), gate = new Promise(resolve => { release = resolve; });
      steps.push({ ...step, reached, gate });
      return { arrived, release };
    },
    script: (...next) => { steps.push(...next); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

// A webhook receiver on node:http. Register it with POST /v1/webhooks and keep the secret it answers with.
import { createServer } from 'node:http';
import { constructWebhookEvent, WebhookSignatureError } from '../src/index.ts';

const secret = process.env.LINKKEY_WEBHOOK_SECRET ?? '';
createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    const event = await constructWebhookEvent(body, req.headers, secret);
    if (event.type === 'message.received') console.log('new message', event.data);
    res.writeHead(200).end('ok');
  } catch (e) {
    res.writeHead(e instanceof WebhookSignatureError ? 400 : 500).end();
  }
}).listen(3000, () => console.log('listening on :3000'));

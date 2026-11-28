// New events without a webhook endpoint: polls list_events. Ctrl-C to stop.
import { Linkkey } from '../src/index.ts';

const lk = new Linkkey();
for await (const e of lk.events({ types: 'message.received,connection.new' })) console.log(e.type, e.data);

// npx tsx examples/find-people.ts   (or node examples/find-people.ts on Node 24)
// Finds real people from a plain-words ask. Runs on public sources by default: no LinkedIn account is used.
import { Linkkey } from '../src/index.ts';

const lk = new Linkkey(); // reads LINKKEY_API_KEY
const answer = await lk.waitForJob(await lk.findPeople({ ask: '5 investment bankers at Goldman Sachs' }));
for (const p of answer.items ?? []) console.log(`${p.name} — ${p.title ?? p.headline ?? ''} ${p.profile_url ?? ''}`);
console.log(answer.note ?? '', answer.meta);
